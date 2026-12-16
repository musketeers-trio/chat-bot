import type { Pool } from "pg";

import type { SqlPool } from "../storage/sql";

/** The same `SqlPool` over a real `pg` pool, so the storage runs unchanged against a server. */
export function pgPool(pool: Pool): SqlPool {
  return {
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async (text, params) => {
            const out = await client.query(text, params as unknown[] | undefined);
            return { rows: out.rows as Record<string, unknown>[] };
          },
        });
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
