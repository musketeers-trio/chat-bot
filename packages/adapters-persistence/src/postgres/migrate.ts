import { readdirSync, readFileSync } from "node:fs";

import type { SqlPool } from "./sql";

const MIGRATIONS_DIR = new URL("./migrations/", import.meta.url);

export interface Migration {
  readonly name: string;
  readonly sql: string;
}

export function loadMigrations(): readonly Migration[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => ({ name: file, sql: readFileSync(new URL(file, MIGRATIONS_DIR), "utf8") }));
}

/**
 * Applies pending migrations, each in its own transaction, in file order. Forward-only. Returns
 * the names it applied. Run it as `chatbot_owner` (DATABASE_MIGRATION_URL), never as the app role.
 */
export async function runMigrations(pool: SqlPool): Promise<readonly string[]> {
  await pool.exec(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  );
  const done = await pool.query<{ name: string }>("SELECT name FROM schema_migrations");
  const applied = new Set(done.rows.map((row) => row.name));
  const ran: string[] = [];
  for (const migration of loadMigrations()) {
    if (applied.has(migration.name)) continue;
    await pool.transaction(async (client) => {
      await client.exec(migration.sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [migration.name]);
    });
    ran.push(migration.name);
  }
  return ran;
}
