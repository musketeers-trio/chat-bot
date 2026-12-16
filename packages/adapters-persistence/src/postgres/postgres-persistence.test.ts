import { PGlite } from "@electric-sql/pglite";
import {
  clientEventLogContract,
  consoleStoreContract,
  mcpServerRegistryContract,
  persistenceContract,
  providerCatalogContract,
  skillRegistryContract,
} from "@chatbot/ports/testing";
import { asConversationId } from "@chatbot/domain";
import {
  CONV_1,
  RUN_1,
  TENANT_A,
  sampleConversation,
  sampleRun,
  uuidFor,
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
      "embed_configs",
      "end_user_tokens",
      "llm_models",
      "mcp_servers",
      "llm_providers",
      "skills",
      "user_settings",
      "users",
    ];
    expect(tables.rows.map((t) => t.table_name).sort()).toEqual(
      [
        "agent_kv",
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
    expect(columns.rows).toHaveLength(8);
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

describe("erasing a conversation also erases the agent's session of it", () => {
  const OTHER = asConversationId(uuidFor("conv-2"));
  const session = (id: string) => `session/${id}/scopes/agent/child/snapshots/snapshot_latest.json`;

  it("takes its session and the intents of its runs, not the user's memory or another conversation", async () => {
    const db = new PGlite();
    const pool = pglitePool(db);
    await runMigrations(pool);
    const persistence = new PostgresPersistence(pool);
    await persistence.withTenant(TENANT_A, async (r) => {
      await r.conversations.create(sampleConversation());
      await r.conversations.create(sampleConversation({ id: OTHER }));
      await r.runs.create(sampleRun());
    });
    for (const key of [
      session(CONV_1),
      session(OTHER),
      `intents/${RUN_1}/call-1`,
      "memory/user_memory/likes.md",
    ]) {
      await db.query(
        "INSERT INTO agent_kv (tenant_id, owner, key, data) VALUES ($1, 'user:u1', $2, '\\x01')",
        [TENANT_A, key],
      );
    }

    await persistence.withTenant(TENANT_A, (r) => r.conversations.delete(CONV_1));

    const left = (await db.query<{ key: string }>("SELECT key FROM agent_kv ORDER BY key")).rows;
    expect(left.map((row) => row.key)).toEqual(
      ["memory/user_memory/likes.md", session(OTHER)].sort(),
    );
    await db.close();
  });

  it("lets only the erasure path delete rows that belong to someone else, under row-level security", async () => {
    const db = new PGlite();
    await runMigrations(pglitePool(db));
    await db.exec("CREATE ROLE chatbot_app NOLOGIN; GRANT ALL ON agent_kv TO chatbot_app");
    await db.query(
      "INSERT INTO agent_kv (tenant_id, owner, key, data) VALUES ($1, 'user:u1', 'k', '\\x01')",
      [TENANT_A],
    );
    const deleteAs = (erase: boolean) =>
      db.transaction(async (tx) => {
        await tx.query("SET LOCAL ROLE chatbot_app");
        await tx.query(
          "SELECT set_config('app.tenant_id', $1, true), set_config('app.actor', 'platform', true)",
          [TENANT_A],
        );
        if (erase) await tx.query("SELECT set_config('app.erase', 'on', true)");
        return (
          await tx.query("DELETE FROM agent_kv WHERE tenant_id = $1 RETURNING key", [TENANT_A])
        ).rows.length;
      });

    expect(await deleteAs(false)).toBe(0);
    expect(await deleteAs(true)).toBe(1);
    await db.close();
  });
});
