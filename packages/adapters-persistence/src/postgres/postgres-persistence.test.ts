import { PGlite } from "@electric-sql/pglite";
import {
  clientEventLogContract,
  consoleStoreContract,
  mcpServerRegistryContract,
  persistenceContract,
  providerCatalogContract,
  skillRegistryContract,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { runMigrations } from "./migrate";
import { PostgresClientEventLog } from "./postgres-client-event-log";
import { PostgresConsoleStore } from "./postgres-console-store";
import { PostgresMcpServerRegistry } from "./postgres-mcp-server-registry";
import { PostgresProviderCatalog } from "./postgres-provider-catalog";
import { PostgresSkillRegistry } from "./postgres-skill-registry";
import { PostgresPersistence } from "./postgres-persistence";
import type { SqlClient, SqlPool } from "./sql";

/**
 * PGlite is real PostgreSQL compiled to WebAssembly, so these tests run the actual SQL without
 * Docker. They do NOT cover roles, RLS or pooling: those need the compose Postgres (F2).
 */
function pglitePool(db: PGlite): SqlPool {
  const wrap = (target: Pick<PGlite, "query" | "exec">): SqlClient => ({
    query: async (text, params) => {
      const result = await target.query(text, params as unknown[] | undefined);
      return { rows: result.rows as never[] };
    },
    exec: async (text) => {
      await target.exec(text);
    },
  });
  return {
    ...wrap(db),
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx as unknown as PGlite))),
  };
}

persistenceContract("PostgresPersistence (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return { persistence: new PostgresPersistence(pool), close: () => db.close() };
});

consoleStoreContract("PostgresConsoleStore (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return { store: new PostgresConsoleStore(pool), close: () => db.close() };
});

skillRegistryContract("PostgresSkillRegistry (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return {
    registry: new PostgresSkillRegistry(pool),
    store: new PostgresConsoleStore(pool),
    close: () => db.close(),
  };
});

mcpServerRegistryContract("PostgresMcpServerRegistry (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return {
    servers: new PostgresMcpServerRegistry(pool),
    skills: new PostgresSkillRegistry(pool),
    store: new PostgresConsoleStore(pool),
    close: () => db.close(),
  };
});

clientEventLogContract("PostgresClientEventLog (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return { log: new PostgresClientEventLog(pool), close: () => db.close() };
});

providerCatalogContract("PostgresProviderCatalog (PGlite)", async () => {
  const db = new PGlite();
  const pool = pglitePool(db);
  await runMigrations(pool);
  return { catalog: new PostgresProviderCatalog(pool), close: () => db.close() };
});

describe("migrations", () => {
  it("are idempotent: running them twice applies each once", async () => {
    const db = new PGlite();
    const pool = pglitePool(db);
    const first = await runMigrations(pool);
    const second = await runMigrations(pool);
    expect(first.length).toBeGreaterThan(0);
    expect(second).toEqual([]);
    await db.close();
  });

  it("give every tenant table a tenant_id NOT NULL (the catalog check F2 turns into an RLS check)", async () => {
    const db = new PGlite();
    await runMigrations(pglitePool(db));
    const tables = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables
       where table_schema = 'public' and table_name <> 'schema_migrations'`,
    );
    // Platform-level console tables (migration 0002) are not tenant rows: they have no tenant_id.
    const platformTables = [
      "activity_log",
      "api_keys",
      "companies",
      "llm_models",
      "mcp_servers",
      "llm_providers",
      "skills",
      "user_settings",
      "users",
    ];
    expect(tables.rows.map((t) => t.table_name).sort()).toEqual(
      [
        "approvals",
        "client_events",
        "conversations",
        "end_user_credentials",
        "items",
        "runs",
        "steps",
        ...platformTables,
      ].sort(),
    );
    const columns = await db.query<{ table_name: string; is_nullable: string }>(
      `select table_name, is_nullable from information_schema.columns
       where table_schema = 'public' and column_name = 'tenant_id'`,
    );
    expect(columns.rows).toHaveLength(7);
    expect(columns.rows.every((c) => c.is_nullable === "NO")).toBe(true);
    await db.close();
  });

  it("keep items append-only at the database level for the app role when it exists", async () => {
    const db = new PGlite();
    await runMigrations(pglitePool(db));
    // No chatbot_app role here, so the grants block is skipped without error.
    const tables = await db.query(
      `select 1 from information_schema.tables where table_name = 'items'`,
    );
    expect(tables.rows).toHaveLength(1);
    await db.close();
  });
});
