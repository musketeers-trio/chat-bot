/**
 * The two things the repositories need from a database driver. `pg` and PGlite both fit behind
 * them, so the same SQL runs in production and in tests without Docker.
 */
export interface SqlClient {
  // The row type is the caller's assertion about the query, as in `pg`.
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
  query<R = Record<string, unknown>>(
    text: string,
    params?: readonly unknown[],
  ): Promise<{ rows: R[] }>;
  /** Runs one or more statements without parameters (migrations). */
  exec(text: string): Promise<void>;
}

export interface SqlPool extends SqlClient {
  /** One transaction on one connection. Commits when `fn` resolves, rolls back when it throws. */
  transaction<T>(fn: (client: SqlClient) => Promise<T>): Promise<T>;
}
