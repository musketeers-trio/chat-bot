import { pgPool, runMigrations } from "@chatbot/adapters-persistence";
import pg from "pg";

import { migrationDatabaseUrl } from "./config";

// Run as the schema owner (DATABASE_MIGRATION_URL), never as the runtime role.
const url = migrationDatabaseUrl();
if (url === undefined || url === "") {
  console.error("DATABASE_MIGRATION_URL is required");
  process.exit(1);
}

const pool = new pg.Pool({ connectionString: url });
try {
  const applied = await runMigrations(pgPool(pool));
  console.info(applied.length === 0 ? "database is up to date" : `applied: ${applied.join(", ")}`);
} finally {
  await pool.end();
}
