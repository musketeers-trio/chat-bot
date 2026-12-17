import type { JsonObject } from "@chatbot/domain";
import type {
  SkillAccess,
  SkillAuth,
  SkillKind,
  SkillMethod,
  SkillRecord,
  SkillRegistry,
} from "@chatbot/ports";

import type { SqlPool } from "./sql";

const MS = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;
const TS = (param: string): string => `to_timestamp(${param}::double precision / 1000)`;
const UNIQUE_VIOLATION = "23505";

interface Row {
  id: string;
  company_id: string;
  slug: string;
  description: string;
  url: string;
  kind: SkillKind;
  method: SkillMethod;
  access: SkillAccess;
  auth: SkillAuth;
  confirm: boolean;
  input_schema: JsonObject;
  timeout_ms: number;
  idempotent: boolean;
  enabled: boolean;
  version: number;
  signing_secret: string;
  mcp_server_id: string | null;
  mcp_tool: string | null;
  app_id: string | null;
  rule: string;
  created_ms: string;
  updated_ms: string;
}

const COLUMNS = `id, company_id, slug, description, url, kind, method, access, auth, confirm, input_schema, timeout_ms,
  idempotent, enabled, version, signing_secret, mcp_server_id, mcp_tool, app_id, rule, ${MS("created_at")} AS created_ms, ${MS("updated_at")} AS updated_ms`;

const toSkill = (r: Row): SkillRecord => ({
  id: r.id,
  companyId: r.company_id,
  slug: r.slug,
  description: r.description,
  url: r.url,
  kind: r.kind,
  method: r.method,
  access: r.access,
  auth: r.auth,
  confirm: r.confirm,
  inputSchema: r.input_schema,
  timeoutMs: r.timeout_ms,
  idempotent: r.idempotent,
  enabled: r.enabled,
  version: r.version,
  sealedSecret: r.signing_secret,
  ...(r.mcp_server_id === null || r.mcp_tool === null
    ? {}
    : { mcp: { serverId: r.mcp_server_id, tool: r.mcp_tool } }),
  ...(r.app_id === null ? {} : { appId: r.app_id }),
  ...(r.rule === "" ? {} : { rule: r.rule }),
  createdAt: Number(r.created_ms),
  updatedAt: Number(r.updated_ms),
});

/** Skills in PostgreSQL. Every query is scoped by company, so one company cannot reach another's. */
export class PostgresSkillRegistry implements SkillRegistry {
  constructor(private readonly pool: SqlPool) {}

  async list(companyId: string): Promise<readonly SkillRecord[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM skills WHERE company_id = $1 ORDER BY slug`,
      [companyId],
    );
    return rows.map(toSkill);
  }

  async listEnabled(companyId: string): Promise<readonly SkillRecord[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM skills WHERE company_id = $1 AND enabled ORDER BY slug`,
      [companyId],
    );
    return rows.map(toSkill);
  }

  async get(companyId: string, id: string): Promise<SkillRecord | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM skills WHERE company_id = $1 AND id = $2`,
      [companyId, id],
    );
    return rows[0] === undefined ? undefined : toSkill(rows[0]);
  }

  async findBySlug(companyId: string, slug: string): Promise<SkillRecord | undefined> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM skills WHERE company_id = $1 AND slug = $2`,
      [companyId, slug],
    );
    return rows[0] === undefined ? undefined : toSkill(rows[0]);
  }

  async insert(s: SkillRecord): Promise<"created" | "slug_taken"> {
    try {
      await this.pool.query(
        `INSERT INTO skills (id, company_id, slug, description, url, kind, method, access, auth,
                             confirm, input_schema, timeout_ms, idempotent, enabled, version,
                             signing_secret, created_at, updated_at, mcp_server_id, mcp_tool,
                             app_id, rule)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
                 ${TS("$17")}, ${TS("$18")}, $19, $20, $21, $22)`,
        [
          s.id,
          s.companyId,
          s.slug,
          s.description,
          s.url,
          s.kind,
          s.method,
          s.access,
          s.auth,
          s.confirm,
          JSON.stringify(s.inputSchema),
          s.timeoutMs,
          s.idempotent,
          s.enabled,
          s.version,
          s.sealedSecret,
          s.createdAt,
          s.updatedAt,
          s.mcp?.serverId ?? null,
          s.mcp?.tool ?? null,
          s.appId ?? null,
          s.rule ?? "",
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

  async update(s: SkillRecord): Promise<void> {
    await this.pool.query(
      `UPDATE skills SET description = $3, url = $4, kind = $5, method = $6, access = $7,
                         auth = $8, confirm = $9, input_schema = $10, timeout_ms = $11,
                         idempotent = $12, enabled = $13, version = $14, signing_secret = $15,
                         updated_at = ${TS("$16")}, mcp_server_id = $17, mcp_tool = $18,
                         rule = $19
        WHERE company_id = $1 AND id = $2`,
      [
        s.companyId,
        s.id,
        s.description,
        s.url,
        s.kind,
        s.method,
        s.access,
        s.auth,
        s.confirm,
        JSON.stringify(s.inputSchema),
        s.timeoutMs,
        s.idempotent,
        s.enabled,
        s.version,
        s.sealedSecret,
        s.updatedAt,
        s.mcp?.serverId ?? null,
        s.mcp?.tool ?? null,
        s.rule ?? "",
      ],
    );
  }

  async delete(companyId: string, id: string): Promise<void> {
    await this.pool.query(`DELETE FROM skills WHERE company_id = $1 AND id = $2`, [companyId, id]);
  }
}
