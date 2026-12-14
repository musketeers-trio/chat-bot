/**
 * The least this package needs from a database driver. `pg` and PGlite both fit behind it, and
 * so does the `SqlPool` of `adapters-persistence`, without this package importing it.
 */
export interface SqlClient {
  query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
}

export interface SqlPool {
  /** One transaction on one connection. Commits when `fn` resolves, rolls back when it throws. */
  transaction<T>(fn: (client: SqlClient) => Promise<T>): Promise<T>;
}
