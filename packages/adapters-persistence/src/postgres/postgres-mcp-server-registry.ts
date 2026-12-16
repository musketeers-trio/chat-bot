import type { McpServerRecord, McpServerRegistry } from "@chatbot/ports";

import type { SqlPool } from "./sql";

const MS = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;
const TS = (param: string): string => `to_timestamp(${param}::double precision / 1000)`;
const UNIQUE_VIOLATION = "23505";

interface Row {
  id: string;
  company_id: string;
  slug: string;
  url: string;
  access_token: string | null;
  api_key_id: string | null;
  protocol_version: string | null;
  synced_ms: string | null;
  created_ms: string;
  updated_ms: string;
}

const COLUMNS = `id, company_id, slug, url, access_token, api_key_id, protocol_version,
  ${MS("synced_at")} AS synced_ms, ${MS("created_at")} AS created_ms, ${MS("updated_at")} AS updated_ms`;

const toServer = (r: Row): McpServerRecord => ({
  id: r.id,
  companyId: r.company_id,
  slug: r.slug,
  url: r.url,
  sealedToken: r.access_token,
  apiKeyId: r.api_key_id,
  protocolVersion: r.protocol_version,
  syncedAt: r.synced_ms === null ? null : Number(r.synced_ms),
  createdAt: Number(r.created_ms),
  updatedAt: Number(r.updated_ms),
});

/**
 * MCP servers in PostgreSQL. Every query is scoped by company. Deleting a server deletes its
 * skills in the same statement (foreign key with `ON DELETE CASCADE`).
 */
export class PostgresMcpServerRegistry implements McpServerRegistry {
  constructor(private readonly pool: SqlPool) {}

  async list(companyId: string): Promise<readonly McpServerRecord[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM mcp_servers WHERE company_id = $1 ORDER BY slug`,
      [companyId],
    );
    return rows.map(toServer);
  }

  async get(companyId: string, id: string): Promise<McpServerRecord | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM mcp_servers WHERE company_id = $1 AND id = $2`,
      [companyId, id],
    );
    return rows[0] === undefined ? undefined : toServer(rows[0]);
  }

  async insert(s: McpServerRecord): Promise<"created" | "slug_taken"> {
    try {
      await this.pool.query(
        `INSERT INTO mcp_servers (id, company_id, slug, url, access_token, protocol_version,
                                  synced_at, created_at, updated_at, api_key_id)
         VALUES ($1, $2, $3, $4, $5, $6, ${TS("$7")}, ${TS("$8")}, ${TS("$9")}, $10)`,
        [
          s.id,
          s.companyId,
          s.slug,
          s.url,
          s.sealedToken,
          s.protocolVersion,
          s.syncedAt,
          s.createdAt,
          s.updatedAt,
          s.apiKeyId,
        ],
      );
      return "created";
    } catch (error) {
      if (
        typeof error === "object" &&
        error !== null &&
        (error as { code?: string }).code === UNIQUE_VIOLATION
      ) {
        return "slug_taken";
      }
      throw error;
    }
  }

  async update(s: McpServerRecord): Promise<void> {
    await this.pool.query(
      `UPDATE mcp_servers SET url = $3, access_token = $4, protocol_version = $5,
                              synced_at = ${TS("$6")}, updated_at = ${TS("$7")}, api_key_id = $8
        WHERE company_id = $1 AND id = $2`,
      [
        s.companyId,
        s.id,
        s.url,
        s.sealedToken,
        s.protocolVersion,
        s.syncedAt,
        s.updatedAt,
        s.apiKeyId,
      ],
    );
  }

  async delete(companyId: string, id: string): Promise<void> {
    await this.pool.query(`DELETE FROM mcp_servers WHERE company_id = $1 AND id = $2`, [
      companyId,
      id,
    ]);
  }
}
