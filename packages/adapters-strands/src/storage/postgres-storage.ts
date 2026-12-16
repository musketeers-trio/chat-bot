import type { Storage } from "@strands-agents/sdk/storage";

import type { SqlClient, SqlPool } from "./sql";

/** Who is acting. The type is part of the owner string, so an id can never pass for the company. */
export type Actor = { readonly kind: "user"; readonly id: string } | { readonly kind: "company" };

export interface StorageScope {
  readonly tenantId: string;
  readonly actor: Actor;
  /** `own`: the actor's own rows. `company`: the rows the whole company shares. */
  readonly space: "own" | "company";
}

const COMPANY = "company";
const ownerOf = (actor: Actor): string => (actor.kind === "company" ? COMPANY : `user:${actor.id}`);

export interface PostgresStorageOptions {
  /** Switched to inside every transaction. Leave it out when the connection already is that role. */
  readonly role?: string | undefined;
}

/**
 * A Strands `Storage` over Postgres, scoped to one tenant and one acting party. It backs both
 * `SessionManager` (conversation snapshots) and the memory stores, so there is one place to apply
 * isolation, retention and erasure.
 *
 * Two independent barriers keep the data apart: this class always filters by tenant and owner,
 * and row-level security rejects anything it did not intend (see `AGENT_STORE_SQL`).
 */
export class PostgresStorage implements Storage {
  private readonly role: string | undefined;

  constructor(
    private readonly pool: SqlPool,
    private readonly scope: StorageScope,
    options: PostgresStorageOptions = {},
  ) {
    this.role = "role" in options ? options.role : "chatbot_app";
  }

  private get target(): string {
    return this.scope.space === "company" ? COMPANY : ownerOf(this.scope.actor);
  }

  private inScope<T>(fn: (client: SqlClient) => Promise<T>): Promise<T> {
    return this.pool.transaction(async (client) => {
      if (this.role !== undefined) await client.query(`SET LOCAL ROLE ${this.role}`);
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.actor', $2, true)",
        [this.scope.tenantId, ownerOf(this.scope.actor)],
      );
      return fn(client);
    });
  }

  async write(key: string, data: Uint8Array): Promise<void> {
    await this.inScope((client) =>
      client.query(
        `INSERT INTO agent_kv (tenant_id, owner, key, data) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, owner, key) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`,
        [this.scope.tenantId, this.target, key, data],
      ),
    );
  }

  async read(key: string): Promise<Uint8Array | null> {
    const { rows } = await this.inScope((client) =>
      client.query("SELECT data FROM agent_kv WHERE tenant_id = $1 AND owner = $2 AND key = $3", [
        this.scope.tenantId,
        this.target,
        key,
      ]),
    );
    const data = rows[0]?.["data"];
    return data instanceof Uint8Array ? new Uint8Array(data) : null;
  }

  async delete(key: string): Promise<void> {
    await this.inScope((client) =>
      client.query("DELETE FROM agent_kv WHERE tenant_id = $1 AND owner = $2 AND key = $3", [
        this.scope.tenantId,
        this.target,
        key,
      ]),
    );
  }

  async list(prefix: string): Promise<string[]> {
    // `starts_with` instead of LIKE: `%` and `_` in a prefix are plain characters.
    const { rows } = await this.inScope((client) =>
      client.query(
        `SELECT key FROM agent_kv WHERE tenant_id = $1 AND owner = $2 AND starts_with(key, $3)
         ORDER BY key COLLATE "C"`,
        [this.scope.tenantId, this.target, prefix],
      ),
    );
    return rows.map((row) => String(row["key"]));
  }
}
