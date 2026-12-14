import type { PGlite } from "@electric-sql/pglite";

import type { SqlClient, SqlPool } from "../storage/sql";

/** PGlite is real PostgreSQL compiled to WebAssembly: the same SQL runs here and in production. */
export function pglitePool(db: PGlite): SqlPool {
  const wrap = (target: Pick<PGlite, "query">): SqlClient => ({
    query: async (text, params) => {
      const result = await target.query(text, params as unknown[] | undefined);
      return { rows: result.rows as Record<string, unknown>[] };
    },
  });
  return { transaction: (fn) => db.transaction((tx) => fn(wrap(tx as unknown as PGlite))) };
}
