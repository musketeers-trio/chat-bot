import { createSuperUser } from "@chatbot/application";
import pg from "pg";

import { consoleDeps } from "./composition/compose";
import { superAccountFromProcess } from "./config";

// Platform team accounts are created here, never over HTTP (standard section 0).
// Usage: SUPER_EMAIL=... SUPER_PASSWORD=... pnpm --filter @chatbot/api create:super
const { email, password, databaseUrl } = superAccountFromProcess();
if (email === "" || password === "" || databaseUrl === "") {
  console.error("SUPER_EMAIL, SUPER_PASSWORD and DATABASE_URL are required");
  process.exit(1);
}
const pool = new pg.Pool({ connectionString: databaseUrl });
try {
  const result = await createSuperUser(consoleDeps(pool), { email, password });
  if (!result.ok) {
    console.error(`Could not create the account: ${result.error.message}`);
    process.exitCode = 1;
  } else {
    console.info(`platform account created: ${result.value.email}`);
  }
} finally {
  await pool.end();
}
