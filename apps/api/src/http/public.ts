import type { ActivityLine, EmbedAppearance } from "@chatbot/application";
import type { Item, Run, RunEvent } from "@chatbot/domain";
import type {
  ApiKeyRecord,
  AppRecord,
  CompanyRecord,
  EmbedConfigRecord,
  LogRecord,
  McpServerRecord,
  SkillRecord,
  UserRecord,
} from "@chatbot/ports";

const iso = (ms: number): string => new Date(ms).toISOString();

export interface PublicRun {
  readonly id: string;
  readonly status: Run["status"];
  readonly conversation_id: string;
  readonly cancel_requested: boolean;
  readonly error: { code: string; message: string; details?: unknown } | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
}

/** Domain objects are never serialized directly: they are mapped to the public contract. */
export function toPublicRun(run: Run): PublicRun {
  return {
    id: run.id,
    status: run.status,
    conversation_id: run.conversationId,
    cancel_requested: run.cancelRequested,
    error:
      run.error === undefined
        ? null
        : {
            code: run.error.code,
            message: run.error.message,
            ...(run.error.details === undefined ? {} : { details: run.error.details }),
          },
    created_at: iso(run.createdAt),
    started_at: run.startedAt === undefined ? null : iso(run.startedAt),
    finished_at: run.finishedAt === undefined ? null : iso(run.finishedAt),
  };
}

export interface PublicMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly parts: readonly unknown[];
  readonly run_id: string | null;
  readonly created_at: string;
}

/** Only what a chat UI shows. Tool calls, reasoning and system events stay internal. */
export function toPublicMessage(item: Item): PublicMessage | undefined {
  if (item.type === "user_message") {
    return {
      id: item.id,
      role: "user",
      parts: [{ type: "text", text: item.text }],
      run_id: item.runId ?? null,
      created_at: iso(item.createdAt),
    };
  }
  if (item.type === "assistant_message") {
    return {
      id: item.id,
      role: "assistant",
      parts: item.parts,
      run_id: item.runId ?? null,
      created_at: iso(item.createdAt),
    };
  }
  return undefined;
}

/** Keys under these names hold tenant-defined data and keep their own casing. */
const OPAQUE_KEYS = new Set(["arguments", "summary", "details"]);

const snake = (key: string): string => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

function snakeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeKeys);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      snake(key),
      OPAQUE_KEYS.has(key) ? entry : snakeKeys(entry),
    ]),
  );
}

/** The SSE `data` of an event: its payload in snake_case, without the transport id and run id. */
export function toPublicEventData(event: RunEvent): unknown {
  const payload = Object.fromEntries(
    Object.entries(event).filter(([key]) => key !== "id" && key !== "runId"),
  );
  return snakeKeys(payload);
}

/* ---------- console (accounts, companies, keys) ---------- */

/** Never carries the password hash. */
export const toPublicUser = (user: UserRecord) => ({
  id: user.id,
  email: user.email,
  role: user.role,
  company_id: user.companyId ?? null,
});

export const toPublicCompany = (c: CompanyRecord) => ({
  id: c.id,
  name: c.name,
  domain: c.domain,
  admin_email: c.adminEmail,
  status: c.status,
  created_at: iso(c.createdAt),
  decided_at: c.decidedAt === undefined ? null : iso(c.decidedAt),
  reason: c.reason ?? null,
  notice: c.notice ?? null,
  cap: { rpm: c.cap.rpm, monthly_tokens: c.cap.monthlyTokens },
  limits: { rpm: c.limits.rpm, monthly_tokens: c.limits.monthlyTokens },
  rules: {
    only_my_business: c.rules.onlyMyBusiness,
    no_prices: c.rules.noPrices,
    handoff: c.rules.handoff,
    hide_personal_data: c.rules.hidePersonalData,
    extra: c.rules.extra,
  },
  byok:
    c.byok === null
      ? null
      : {
          provider: c.byok.provider,
          model: c.byok.model,
          last4: c.byok.last4,
          updated_at: iso(c.byok.updatedAt),
        },
  skill_source: c.skillSource ?? "api",
});

/** A row of the platform team's user list. Never carries the password hash. */
export const toPublicUserRow = (row: { user: UserRecord; companyName?: string }) => ({
  ...toPublicUser(row.user),
  company_name: row.companyName ?? null,
  disabled: row.user.disabledAt !== undefined,
  created_at: iso(row.user.createdAt),
});

/** Never carries the key hash. */
/** `mcpReady`: its sealed copy is kept, so MCP can be switched on without pasting it. */
export const toPublicKey = (k: ApiKeyRecord, mcpReady?: boolean) => ({
  id: k.id,
  company_id: k.companyId,
  label: k.label,
  prefix: k.prefix,
  last4: k.last4,
  created_at: iso(k.createdAt),
  created_by: k.createdBy,
  revoked_at: k.revokedAt === undefined ? null : iso(k.revokedAt),
  api_enabled: k.apiEnabled ?? true,
  mcp_enabled: k.mcpEnabled ?? false,
  mcp_ready: mcpReady ?? false,
  /** The app the key belongs to; `null` for a key made before apps existed. */
  app_id: k.appId ?? null,
});

/** One of the company's apps and what it set up for it. Absent settings are `null`. */
export const toPublicApp = (a: AppRecord) => {
  const c = a.config;
  return {
    id: a.id,
    name: a.name,
    created_at: iso(a.createdAt),
    config: {
      ai: c.ai ?? null,
      know: c.know ?? null,
      rules: c.rules ?? null,
      skills: c.skills ?? null,
      rules_set:
        c.rulesSet === undefined
          ? null
          : {
              only_my_business: c.rulesSet.onlyMyBusiness,
              no_prices: c.rulesSet.noPrices,
              handoff: c.rulesSet.handoff,
              hide_personal_data: c.rulesSet.hidePersonalData,
              extra: c.rulesSet.extra,
            },
      sources: c.sources ?? null,
      layout: c.layout ?? null,
    },
  };
};

/** What a company's embedded chat is configured with. */
export const toPublicEmbedConfig = (c: EmbedConfigRecord) => ({
  theme: c.theme,
  greeting: c.greeting,
  allowed_origins: c.allowedOrigins,
  updated_at: c.updatedAt === 0 ? null : iso(c.updatedAt),
});

/** What the iframe page may read before anyone is signed in: nothing about the company's account. */
export const toPublicEmbedPage = (c: EmbedConfigRecord, appearance: EmbedAppearance) => ({
  company_id: c.companyId,
  theme: c.theme,
  greeting: c.greeting,
  allowed_origins: c.allowedOrigins,
  /** The look the company chose in its profile; each field may be missing. */
  appearance,
});

export const toPublicLog = (l: LogRecord) => ({ id: l.id, at: iso(l.at), text: l.text });

/**
 * One line of the activity log. Absent values are `null`, never missing. The item reference and
 * the dedupe key stay inside: `text` is the (shortened, key-free) message the event points at.
 */
export const toPublicClientEvent = ({ event, text }: ActivityLine) => ({
  id: event.id,
  at: iso(event.at),
  kind: event.kind,
  severity: event.severity,
  tenant_id: event.tenantId,
  conversation_id: event.conversationId ?? null,
  run_id: event.runId ?? null,
  end_user_id: event.endUserId ?? null,
  code: event.code ?? null,
  detail: event.detail ?? null,
  text: text ?? null,
});

/** Never carries the signing secret, not even sealed. */
export const toPublicSkill = (k: SkillRecord) => ({
  id: k.id,
  slug: k.slug,
  description: k.description,
  url: k.url,
  kind: k.kind,
  method: k.method,
  access: k.access,
  auth: k.auth,
  confirm: k.confirm,
  input_schema: k.inputSchema,
  timeout_ms: k.timeoutMs,
  idempotent: k.idempotent,
  enabled: k.enabled,
  version: k.version,
  /** Where an `mcp` skill comes from; `null` for the others. */
  mcp: k.mcp === undefined ? null : { server_id: k.mcp.serverId, tool: k.mcp.tool },
  /** The app the skill belongs to; `null` for a skill made before apps existed. */
  app_id: k.appId ?? null,
  /** The skill's own rule; `null` for none. */
  rule: k.rule ?? null,
  created_at: iso(k.createdAt),
  updated_at: iso(k.updatedAt),
});

/** An MCP server. Its token never leaves the server: only whether there is one. */
export const toPublicMcpServer = (m: McpServerRecord) => ({
  id: m.id,
  slug: m.slug,
  url: m.url,
  has_token: m.sealedToken !== null,
  /** The platform API key sent as its token, or `null` when it has a token of its own (or none). */
  api_key_id: m.apiKeyId,
  /** Its API key is revoked or switched off for MCP: its tools are not called. */
  paused: m.apiKeyId !== null && m.sealedToken === null,
  protocol_version: m.protocolVersion,
  synced_at: m.syncedAt === null ? null : iso(m.syncedAt),
  created_at: iso(m.createdAt),
  updated_at: iso(m.updatedAt),
});
