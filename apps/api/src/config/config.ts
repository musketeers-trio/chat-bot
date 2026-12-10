import { asBotVersionId, asTenantId, type BotVersionId, type TenantId } from "@chatbot/domain";

export interface ApiRuntimeConfig {
  readonly nodeEnv: "development" | "production";
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  readonly redisUrl: string;
  /** MVP: one shared secret the front sends as `Authorization: Bearer <key>`. */
  readonly apiKey: string;
  /** Browser origins allowed to call the API. `*` is allowed outside production only. */
  readonly corsOrigins: readonly string[];
  /** MVP: the single tenant and bot every request uses. The worker must use the same ids. */
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  readonly sseHeartbeatMs: number;
}

export type ConfigResult =
  | { readonly ok: true; readonly value: ApiRuntimeConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

type Env = Readonly<Record<string, string | undefined>>;

const DEFAULT_TENANT_ID = "00000000-0000-4000-8000-000000000001";
const DEFAULT_BOT_VERSION_ID = "00000000-0000-4000-8000-000000000002";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The only place the API's environment is read. Errors name variables, never their values. */
export function loadConfig(env: Env): ConfigResult {
  const errors: string[] = [];

  const oneOf = <T extends string>(name: string, allowed: readonly T[], fallback: T): T => {
    const raw = env[name] ?? fallback;
    const match = allowed.find((candidate) => candidate === raw);
    if (match !== undefined) return match;
    errors.push(`${name} must be one of: ${allowed.join(", ")}`);
    return fallback;
  };
  const url = (name: string, protocols: readonly string[]): string => {
    const raw = env[name];
    try {
      if (raw !== undefined && protocols.includes(new URL(raw).protocol)) return raw;
    } catch {
      // reported below
    }
    errors.push(`${name} must be a URL with protocol ${protocols.join(" or ")}`);
    return "";
  };
  const integer = (name: string, fallback: number, min: number, max: number): number => {
    const value = Number(env[name] ?? String(fallback));
    if (Number.isInteger(value) && value >= min && value <= max) return value;
    errors.push(`${name} must be an integer from ${String(min)} to ${String(max)}`);
    return fallback;
  };
  const uuid = (name: string, fallback: string): string => {
    const raw = env[name] ?? fallback;
    if (UUID.test(raw)) return raw;
    errors.push(`${name} must be a UUID`);
    return fallback;
  };

  const nodeEnv = oneOf("NODE_ENV", ["development", "production"], "development");
  const logLevel = oneOf("LOG_LEVEL", ["debug", "info", "warn", "error"], "info");
  const port = integer("PORT", 3000, 1, 65_535);
  const databaseUrl = url("DATABASE_URL", ["postgres:", "postgresql:"]);
  const redisUrl = url("REDIS_URL", ["redis:", "rediss:"]);
  const sseHeartbeatMs = integer("SSE_HEARTBEAT_MS", 15_000, 10, 120_000);

  const apiKey = env["API_KEY"] ?? "";
  if (apiKey.length < 24) errors.push("API_KEY must be at least 24 characters");

  const corsOrigins = (env["CORS_ORIGINS"] ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
  for (const origin of corsOrigins) {
    if (origin === "*") {
      if (nodeEnv === "production") errors.push("CORS_ORIGINS must not be * in production");
      continue;
    }
    try {
      const parsed = new URL(origin);
      if (parsed.origin !== origin) throw new Error("not an origin");
    } catch {
      errors.push(
        "CORS_ORIGINS must be a comma-separated list of origins like https://app.example.com",
      );
      break;
    }
  }

  const tenantId = uuid("DEFAULT_TENANT_ID", DEFAULT_TENANT_ID);
  const botVersionId = uuid("DEFAULT_BOT_VERSION_ID", DEFAULT_BOT_VERSION_ID);

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      nodeEnv,
      logLevel,
      host: env["HOST"] ?? "0.0.0.0",
      port,
      databaseUrl,
      redisUrl,
      apiKey,
      corsOrigins,
      tenantId: asTenantId(tenantId),
      botVersionId: asBotVersionId(botVersionId),
      sseHeartbeatMs,
    },
  };
}

export const loadConfigFromProcess = (): ConfigResult => loadConfig(process.env);

/** The migration command is the only consumer of the owner connection. */
export function migrationDatabaseUrl(): string | undefined {
  return process.env["DATABASE_MIGRATION_URL"];
}
