import type { Pool, PoolClient } from "pg";

import type { SqlClient, SqlPool } from "./sql";

const wrap = (target: Pick<PoolClient, "query">): SqlClient => ({
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  query: async <R>(text: string, params?: readonly unknown[]) => {
    const result = await target.query(text, params as unknown[] | undefined);
    return { rows: result.rows as R[] };
  },
  exec: async (text) => {
    await target.query(text);
  },
});

/**
 * Production pool over `pg`. Connect as `chatbot_app` (not the owner, no BYPASSRLS), or row-level
 * security is silently bypassed. Migrations run through a separate pool as `chatbot_owner`.
 */
export function pgPool(pool: Pool): SqlPool {
  return {
    ...wrap(pool),
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrap(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
