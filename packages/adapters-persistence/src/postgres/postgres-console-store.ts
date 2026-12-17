import type {
  ApiKeyRecord,
  AppConfig,
  AppRecord,
  ByokSummary,
  CompanyRecord,
  ConsoleStore,
  EmbedConfigRecord,
  EndUserTokenRecord,
  Limits,
  LogRecord,
  Rules,
  SkillSource,
  UserRecord,
} from "@chatbot/ports";

import type { SqlClient, SqlPool } from "./sql";

const MS = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;
const TS = (param: string): string => `to_timestamp(${param}::double precision / 1000)`;
const UNIQUE_VIOLATION = "23505";

interface CompanyRow {
  id: string;
  name: string;
  domain: string;
  admin_email: string;
  status: CompanyRecord["status"];
  created_ms: string;
  decided_ms: string | null;
  reason: string | null;
  notice: "approved" | "reactivated" | null;
  cap: Limits;
  limits: Limits;
  rules: Rules;
  byok: ByokSummary | null;
  skill_source: SkillSource;
}

const COMPANY_COLUMNS = `id, name, domain, admin_email, status, ${MS("created_at")} AS created_ms,
  ${MS("decided_at")} AS decided_ms, reason, notice, cap, limits, rules, byok, skill_source`;

const toCompany = (r: CompanyRow): CompanyRecord => ({
  id: r.id,
  name: r.name,
  domain: r.domain,
  adminEmail: r.admin_email,
  status: r.status,
  createdAt: Number(r.created_ms),
  ...(r.decided_ms === null ? {} : { decidedAt: Number(r.decided_ms) }),
  ...(r.reason === null ? {} : { reason: r.reason }),
  ...(r.notice === null ? {} : { notice: r.notice }),
  cap: r.cap,
  limits: r.limits,
  rules: r.rules,
  byok: r.byok,
  // `api` is the default and is left out, like every other default.
  ...(r.skill_source === "mcp" ? { skillSource: r.skill_source } : {}),
});

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRecord["role"];
  company_id: string | null;
  created_ms: string;
  disabled_ms: string | null;
}

const USER_COLUMNS = `id, email, password_hash, role, company_id, ${MS("created_at")} AS created_ms,
  ${MS("disabled_at")} AS disabled_ms`;

const toUser = (r: UserRow): UserRecord => ({
  id: r.id,
  email: r.email,
  passwordHash: r.password_hash,
  role: r.role,
  ...(r.company_id === null ? {} : { companyId: r.company_id }),
  createdAt: Number(r.created_ms),
  ...(r.disabled_ms === null ? {} : { disabledAt: Number(r.disabled_ms) }),
});

interface KeyRow {
  id: string;
  company_id: string;
  label: string;
  prefix: string;
  last4: string;
  key_hash: string;
  created_by: ApiKeyRecord["createdBy"];
  created_ms: string;
  revoked_ms: string | null;
  api_enabled: boolean;
  mcp_enabled: boolean;
  app_id: string | null;
}

const KEY_COLUMNS = `id, company_id, label, prefix, last4, key_hash, created_by, api_enabled, mcp_enabled, app_id,
  ${MS("created_at")} AS created_ms, ${MS("revoked_at")} AS revoked_ms`;

const toKey = (r: KeyRow): ApiKeyRecord => ({
  id: r.id,
  companyId: r.company_id,
  label: r.label,
  prefix: r.prefix,
  last4: r.last4,
  keyHash: r.key_hash,
  createdBy: r.created_by,
  createdAt: Number(r.created_ms),
  ...(r.revoked_ms === null ? {} : { revokedAt: Number(r.revoked_ms) }),
  // Only what differs from the defaults (API on, MCP off), so a saved key reads back as written.
  ...(r.api_enabled ? {} : { apiEnabled: false }),
  ...(r.mcp_enabled ? { mcpEnabled: true } : {}),
  ...(r.app_id === null ? {} : { appId: r.app_id }),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface AppRow {
  id: string;
  company_id: string;
  name: string;
  config: AppConfig;
  created_ms: string;
}

const APP_COLUMNS = `id, company_id, name, config, ${MS("created_at")} AS created_ms`;

const toApp = (r: AppRow): AppRecord => ({
  id: r.id,
  companyId: r.company_id,
  name: r.name,
  createdAt: Number(r.created_ms),
  config: r.config,
});

interface EndUserTokenRow {
  id: string;
  company_id: string;
  external_id: string;
  kind: EndUserTokenRecord["kind"];
  attributes: EndUserTokenRecord["attributes"];
  token_hash: string;
  created_ms: string;
  expires_ms: string;
  revoked_ms: string | null;
}

interface EmbedConfigRow {
  company_id: string;
  theme: EmbedConfigRecord["theme"];
  greeting: string;
  allowed_origins: string[];
  updated_ms: string;
}

const END_USER_TOKEN_COLUMNS = `id, company_id, external_id, kind, attributes, token_hash,
  ${MS("created_at")} AS created_ms, ${MS("expires_at")} AS expires_ms,
  ${MS("revoked_at")} AS revoked_ms`;

const toEndUserToken = (r: EndUserTokenRow): EndUserTokenRecord => ({
  id: r.id,
  companyId: r.company_id,
  externalId: r.external_id,
  kind: r.kind,
  attributes: r.attributes,
  tokenHash: r.token_hash,
  createdAt: Number(r.created_ms),
  expiresAt: Number(r.expires_ms),
  ...(r.revoked_ms === null ? {} : { revokedAt: Number(r.revoked_ms) }),
});

const isUniqueViolation = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { code?: string }).code === UNIQUE_VIOLATION;

async function insertUser(sql: SqlClient, user: UserRecord): Promise<void> {
  await sql.query(
    `INSERT INTO users (id, email, password_hash, role, company_id, created_at)
     VALUES ($1, $2, $3, $4, $5, ${TS("$6")})`,
    [user.id, user.email, user.passwordHash, user.role, user.companyId ?? null, user.createdAt],
  );
}

/** Platform-level console data in PostgreSQL. No tenant scoping: the console spans companies. */
export class PostgresConsoleStore implements ConsoleStore {
  constructor(private readonly pool: SqlPool) {}

  async createCompanyAccount(
    company: CompanyRecord,
    user: UserRecord,
  ): Promise<"created" | "email_taken"> {
    try {
      await this.pool.transaction(async (sql) => {
        await this.upsertCompany(sql, company);
        await insertUser(sql, user);
      });
      return "created";
    } catch (error) {
      // The unique index on lower(email) is what makes two simultaneous sign-ups safe.
      if (isUniqueViolation(error)) return "email_taken";
      throw error;
    }
  }

  async createUser(user: UserRecord): Promise<"created" | "email_taken"> {
    try {
      await insertUser(this.pool, user);
      return "created";
    } catch (error) {
      if (isUniqueViolation(error)) return "email_taken";
      throw error;
    }
  }

  async findUserByEmail(email: string): Promise<UserRecord | undefined> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE lower(email) = lower($1)`,
      [email],
    );
    return rows[0] === undefined ? undefined : toUser(rows[0]);
  }

  async findUserById(id: string): Promise<UserRecord | undefined> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? undefined : toUser(rows[0]);
  }

  async listUsers(): Promise<readonly UserRecord[]> {
    const { rows } = await this.pool.query<UserRow>(
      `SELECT ${USER_COLUMNS} FROM users ORDER BY created_at DESC`,
    );
    return rows.map(toUser);
  }

  async updateUser(user: UserRecord): Promise<void> {
    await this.pool.query(
      `UPDATE users SET password_hash = $2, disabled_at = ${TS("$3")} WHERE id = $1`,
      [user.id, user.passwordHash, user.disabledAt ?? null],
    );
  }

  async listCompanies(): Promise<readonly CompanyRecord[]> {
    const { rows } = await this.pool.query<CompanyRow>(
      `SELECT ${COMPANY_COLUMNS} FROM companies ORDER BY created_at DESC`,
    );
    return rows.map(toCompany);
  }

  async getCompany(id: string): Promise<CompanyRecord | undefined> {
    const { rows } = await this.pool.query<CompanyRow>(
      `SELECT ${COMPANY_COLUMNS} FROM companies WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? undefined : toCompany(rows[0]);
  }

  async saveCompany(company: CompanyRecord): Promise<void> {
    await this.upsertCompany(this.pool, company);
  }

  private async upsertCompany(sql: SqlClient, c: CompanyRecord): Promise<void> {
    await sql.query(
      `INSERT INTO companies (id, name, domain, admin_email, status, created_at, decided_at, reason, notice, cap, limits, rules, byok, skill_source)
       VALUES ($1, $2, $3, $4, $5, ${TS("$6")}, ${TS("$7")}, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name, domain = EXCLUDED.domain, admin_email = EXCLUDED.admin_email,
         status = EXCLUDED.status, decided_at = EXCLUDED.decided_at, reason = EXCLUDED.reason,
         notice = EXCLUDED.notice, cap = EXCLUDED.cap, limits = EXCLUDED.limits,
         rules = EXCLUDED.rules, byok = EXCLUDED.byok, skill_source = EXCLUDED.skill_source`,
      [
        c.id,
        c.name,
        c.domain,
        c.adminEmail,
        c.status,
        c.createdAt,
        c.decidedAt ?? null,
        c.reason ?? null,
        c.notice ?? null,
        JSON.stringify(c.cap),
        JSON.stringify(c.limits),
        JSON.stringify(c.rules),
        c.byok === null ? null : JSON.stringify(c.byok),
        c.skillSource ?? "api",
      ],
    );
  }

  async listKeys(companyId?: string): Promise<readonly ApiKeyRecord[]> {
    const { rows } =
      companyId === undefined
        ? await this.pool.query<KeyRow>(
            `SELECT ${KEY_COLUMNS} FROM api_keys ORDER BY created_at DESC`,
          )
        : await this.pool.query<KeyRow>(
            `SELECT ${KEY_COLUMNS} FROM api_keys WHERE company_id = $1 ORDER BY created_at DESC`,
            [companyId],
          );
    return rows.map(toKey);
  }

  async getKey(id: string): Promise<ApiKeyRecord | undefined> {
    const { rows } = await this.pool.query<KeyRow>(
      `SELECT ${KEY_COLUMNS} FROM api_keys WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? undefined : toKey(rows[0]);
  }

  async saveKey(k: ApiKeyRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO api_keys (id, company_id, label, prefix, last4, key_hash, created_by, created_at, revoked_at,
                             api_enabled, mcp_enabled, app_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, ${TS("$8")}, ${TS("$9")}, $10, $11, $12)
       ON CONFLICT (id) DO UPDATE SET label = EXCLUDED.label, revoked_at = EXCLUDED.revoked_at,
         api_enabled = EXCLUDED.api_enabled, mcp_enabled = EXCLUDED.mcp_enabled`,
      [
        k.id,
        k.companyId,
        k.label,
        k.prefix,
        k.last4,
        k.keyHash,
        k.createdBy,
        k.createdAt,
        k.revokedAt ?? null,
        k.apiEnabled ?? true,
        k.mcpEnabled ?? false,
        k.appId ?? null,
      ],
    );
  }

  async listApps(companyId: string): Promise<readonly AppRecord[]> {
    const { rows } = await this.pool.query<AppRow>(
      `SELECT ${APP_COLUMNS} FROM apps WHERE company_id = $1 ORDER BY created_at DESC, id`,
      [companyId],
    );
    return rows.map(toApp);
  }

  async getApp(companyId: string, id: string): Promise<AppRecord | undefined> {
    // An id that is not a uuid names no app (the column would reject it with an error).
    if (!UUID.test(id)) return undefined;
    const { rows } = await this.pool.query<AppRow>(
      `SELECT ${APP_COLUMNS} FROM apps WHERE company_id = $1 AND id = $2`,
      [companyId, id],
    );
    return rows[0] === undefined ? undefined : toApp(rows[0]);
  }

  async saveApp(a: AppRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO apps (id, company_id, name, created_at, config) VALUES ($1, $2, $3, ${TS("$4")}, $5)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, config = EXCLUDED.config
         WHERE apps.company_id = EXCLUDED.company_id`,
      [a.id, a.companyId, a.name, a.createdAt, JSON.stringify(a.config)],
    );
  }

  async findKeyByHash(keyHash: string): Promise<ApiKeyRecord | undefined> {
    const { rows } = await this.pool.query<KeyRow>(
      `SELECT ${KEY_COLUMNS} FROM api_keys WHERE key_hash = $1`,
      [keyHash],
    );
    return rows[0] === undefined ? undefined : toKey(rows[0]);
  }

  async getKeySecret(keyId: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ sealed_secret: string | null }>(
      `SELECT sealed_secret FROM api_keys WHERE id = $1`,
      [keyId],
    );
    return rows[0]?.sealed_secret ?? undefined;
  }

  async saveKeySecret(keyId: string, sealed: string | null): Promise<void> {
    await this.pool.query(`UPDATE api_keys SET sealed_secret = $2 WHERE id = $1`, [keyId, sealed]);
  }

  async saveEndUserToken(t: EndUserTokenRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO end_user_tokens
         (id, company_id, external_id, kind, attributes, token_hash, created_at, expires_at, revoked_at)
       VALUES ($1, $2, $3, $4, $5, $6, ${TS("$7")}, ${TS("$8")}, ${TS("$9")})
       ON CONFLICT (id) DO UPDATE SET revoked_at = EXCLUDED.revoked_at`,
      [
        t.id,
        t.companyId,
        t.externalId,
        t.kind,
        JSON.stringify(t.attributes),
        t.tokenHash,
        t.createdAt,
        t.expiresAt,
        t.revokedAt ?? null,
      ],
    );
  }

  async findEndUserTokenByHash(tokenHash: string): Promise<EndUserTokenRecord | undefined> {
    const { rows } = await this.pool.query<EndUserTokenRow>(
      `SELECT ${END_USER_TOKEN_COLUMNS} FROM end_user_tokens WHERE token_hash = $1`,
      [tokenHash],
    );
    return rows[0] === undefined ? undefined : toEndUserToken(rows[0]);
  }

  async revokeEndUserTokens(companyId: string, externalId: string, at: number): Promise<void> {
    await this.pool.query(
      `UPDATE end_user_tokens SET revoked_at = ${TS("$3")}
       WHERE company_id = $1 AND external_id = $2 AND revoked_at IS NULL`,
      [companyId, externalId, at],
    );
  }

  async getEmbedConfig(companyId: string): Promise<EmbedConfigRecord | undefined> {
    const { rows } = await this.pool.query<EmbedConfigRow>(
      `SELECT company_id, theme, greeting, allowed_origins, ${MS("updated_at")} AS updated_ms
       FROM embed_configs WHERE company_id = $1`,
      [companyId],
    );
    const r = rows[0];
    return r === undefined
      ? undefined
      : {
          companyId: r.company_id,
          theme: r.theme,
          greeting: r.greeting,
          allowedOrigins: r.allowed_origins,
          updatedAt: Number(r.updated_ms),
        };
  }

  async saveEmbedConfig(c: EmbedConfigRecord): Promise<void> {
    await this.pool.query(
      `INSERT INTO embed_configs (company_id, theme, greeting, allowed_origins, updated_at)
       VALUES ($1, $2, $3, $4, ${TS("$5")})
       ON CONFLICT (company_id) DO UPDATE SET theme = EXCLUDED.theme, greeting = EXCLUDED.greeting,
         allowed_origins = EXCLUDED.allowed_origins, updated_at = EXCLUDED.updated_at`,
      [c.companyId, c.theme, c.greeting, JSON.stringify(c.allowedOrigins), c.updatedAt],
    );
  }

  async isEmbedOriginListed(origin: string): Promise<boolean> {
    // `@>` on jsonb compares whole string elements, so no pattern or case rule can sneak in.
    const { rows } = await this.pool.query<{ listed: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM embed_configs e JOIN companies c ON c.id = e.company_id
         WHERE c.status = 'approved' AND e.allowed_origins @> to_jsonb($1::text)
       ) AS listed`,
      [origin],
    );
    return rows[0]?.listed === true;
  }

  async appendLog(entry: LogRecord): Promise<void> {
    await this.pool.query(`INSERT INTO activity_log (id, at, text) VALUES ($1, ${TS("$2")}, $3)`, [
      entry.id,
      entry.at,
      entry.text,
    ]);
  }

  async listLog(limit: number): Promise<readonly LogRecord[]> {
    const { rows } = await this.pool.query<{ id: string; at_ms: string; text: string }>(
      `SELECT id, ${MS("at")} AS at_ms, text FROM activity_log ORDER BY at DESC LIMIT $1`,
      [limit],
    );
    return rows.map((r) => ({ id: r.id, at: Number(r.at_ms), text: r.text }));
  }

  async getByokSecret(companyId: string): Promise<string | undefined> {
    const { rows } = await this.pool.query<{ byok_secret: string | null }>(
      `SELECT byok_secret FROM companies WHERE id = $1`,
      [companyId],
    );
    return rows[0]?.byok_secret ?? undefined;
  }

  async saveByokSecret(companyId: string, sealed: string | null): Promise<void> {
    await this.pool.query(`UPDATE companies SET byok_secret = $2 WHERE id = $1`, [
      companyId,
      sealed,
    ]);
  }

  async getSettings(userId: string): Promise<Record<string, unknown> | undefined> {
    const { rows } = await this.pool.query<{ settings: Record<string, unknown> }>(
      `SELECT settings FROM user_settings WHERE user_id = $1`,
      [userId],
    );
    return rows[0]?.settings;
  }

  async saveSettings(userId: string, settings: Record<string, unknown>): Promise<void> {
    await this.pool.query(
      `INSERT INTO user_settings (user_id, settings) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET settings = EXCLUDED.settings`,
      [userId, JSON.stringify(settings)],
    );
  }
}
