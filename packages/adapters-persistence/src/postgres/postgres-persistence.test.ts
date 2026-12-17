import { PGlite } from "@electric-sql/pglite";
import {
  clientEventLogContract,
  consoleStoreContract,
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

import { loadMigrations, runMigrations } from "./migrate";
import { PostgresClientEventLog } from "./postgres-client-event-log";
import { PostgresConsoleStore } from "./postgres-console-store";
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
      "apps",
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

describe("migration 0020 gives every company's keys and skills an app", () => {
  const C1 = "00000000-0000-4000-8000-0000000000c1";
  const C2 = "00000000-0000-4000-8000-0000000000c2";
  const C3 = "00000000-0000-4000-8000-0000000000c3";
  const K1 = "00000000-0000-4000-8000-0000000000b1";
  const K2 = "00000000-0000-4000-8000-0000000000b2";
  const K3 = "00000000-0000-4000-8000-0000000000b3";
  const S1 = "00000000-0000-4000-8000-0000000000f1";
  const S2 = "00000000-0000-4000-8000-0000000000f2";
  const S3 = "00000000-0000-4000-8000-0000000000f3";

  /** The database as it was before 0020, with data in it. */
  async function before0020(): Promise<{ db: PGlite; pool: SqlPool }> {
    const db = new PGlite();
    const pool = pglitePool(db);
    await pool.exec(
      `CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
    );
    for (const m of loadMigrations().filter((m) => m.name < "0020")) {
      await pool.exec(m.sql);
      await pool.query("INSERT INTO schema_migrations (name) VALUES ($1)", [m.name]);
    }
    for (const id of [C1, C2, C3]) {
      await pool.query(
        `INSERT INTO companies (id, name, domain, admin_email, status, created_at, cap, limits, rules)
         VALUES ($1, $2, 'x.co', $3, 'approved', now(), '{}', '{}', '{}')`,
        [id, `company ${id}`, `${id}@x.co`],
      );
    }
    const keyRow = (id: string, label: string, at: string, revoked: string | null) =>
      pool.query(
        `INSERT INTO api_keys (id, company_id, label, prefix, last4, key_hash, created_by, created_at, revoked_at)
         VALUES ($1, $2, $3, 'mk_live_', 'abcd', $6, 'company', $4::timestamptz, $5::timestamptz)`,
        [id, C1, label, at, revoked, `hash-${id}`],
      );
    await keyRow(K1, "Tienda", "2026-01-01", null);
    await keyRow(K2, "Soporte", "2026-02-01", null);
    await keyRow(K3, "Vieja", "2025-12-01", "2026-03-01");
    const skillRow = (id: string, companyId: string, slug: string) =>
      pool.query(
        `INSERT INTO skills (id, company_id, slug, description, url, input_schema, timeout_ms,
                             signing_secret, created_at, updated_at)
         VALUES ($1, $2, $3, 'd', 'https://x.co', '{}', 5000, 's', now(), now())`,
        [id, companyId, slug],
      );
    await skillRow(S1, C1, "uno");
    await skillRow(S2, C1, "dos");
    await skillRow(S3, C2, "tres");
    return { db, pool };
  }

  it("turns each active key into its own app with the key's id and label, and leaves revoked keys out", async () => {
    const { db, pool } = await before0020();
    expect(await runMigrations(pool)).toContain("0020_apps.sql");
    const apps = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM apps WHERE company_id = $1 ORDER BY created_at`,
      [C1],
    );
    expect(apps.rows).toEqual([
      { id: K1, name: "Tienda" },
      { id: K2, name: "Soporte" },
    ]);
    const keys = await pool.query<{ id: string; app_id: string | null }>(
      `SELECT id, app_id FROM api_keys ORDER BY id`,
    );
    expect(keys.rows).toEqual([
      { id: K1, app_id: K1 },
      { id: K2, app_id: K2 },
      { id: K3, app_id: null },
    ]);
    await db.close();
  });

  it("puts existing skills in the oldest active app, or in a new 'Mi app' when the company has no key", async () => {
    const { db, pool } = await before0020();
    await runMigrations(pool);
    const skills = await pool.query<{ id: string; app_id: string; rule: string }>(
      `SELECT id, app_id, rule FROM skills ORDER BY id`,
    );
    const c2App = await pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM apps WHERE company_id = $1`,
      [C2],
    );
    expect(c2App.rows).toHaveLength(1);
    expect(c2App.rows[0]?.name).toBe("Mi app");
    expect(skills.rows).toEqual([
      { id: S1, app_id: K1, rule: "" },
      { id: S2, app_id: K1, rule: "" },
      { id: S3, app_id: c2App.rows[0]?.id, rule: "" },
    ]);
    const c3Apps = await pool.query(`SELECT 1 FROM apps WHERE company_id = $1`, [C3]);
    expect(c3Apps.rows).toEqual([]);
    await db.close();
  });

  it("runs once: a second run applies nothing and writes no second audit line", async () => {
    const { db, pool } = await before0020();
    await runMigrations(pool);
    expect(await runMigrations(pool)).toEqual([]);
    const log = await pool.query(`SELECT 1 FROM activity_log`);
    expect(log.rows).toHaveLength(1);
    await db.close();
  });

  it("writes no audit line on a database with nothing to move", async () => {
    const db = new PGlite();
    const pool = pglitePool(db);
    await runMigrations(pool);
    const log = await pool.query(`SELECT 1 FROM activity_log`);
    expect(log.rows).toEqual([]);
    await db.close();
  });

  it("breaks a tie between keys created at the same time by the lower id", async () => {
    const { db, pool } = await before0020();
    await pool.query(`UPDATE api_keys SET created_at = '2026-01-01' WHERE id = $1`, [K2]);
    await pool.query(`UPDATE api_keys SET created_at = '2026-01-01' WHERE id = $1`, [K1]);
    await runMigrations(pool);
    const skills = await pool.query<{ app_id: string }>(
      `SELECT DISTINCT app_id FROM skills WHERE company_id = $1`,
      [C1],
    );
    expect(skills.rows).toEqual([{ app_id: K1 }]);
    await db.close();
  });

  it("writes an audit line, and refuses a key or a skill pointing at another company's app", async () => {
    const { db, pool } = await before0020();
    await runMigrations(pool);
    const log = await pool.query<{ text: string }>(`SELECT text FROM activity_log`);
    expect(log.rows.map((r) => r.text)).toEqual([
      "Migración 0020: 2 apps creadas desde keys activas y 1 app «Mi app» para skills sin key",
    ]);
    await expect(
      pool.query(`UPDATE skills SET app_id = $1 WHERE id = $2`, [K1, S3]),
    ).rejects.toThrow();
    await expect(
      pool.query(
        `UPDATE api_keys SET app_id = (SELECT id FROM apps WHERE company_id = $1) WHERE id = $2`,
        [C2, K3],
      ),
    ).rejects.toThrow();
    await db.close();
  });
});
