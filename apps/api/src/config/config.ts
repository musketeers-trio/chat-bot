import { asBotVersionId, asTenantId, type BotVersionId, type TenantId } from "@chatbot/domain";

export interface ApiRuntimeConfig {
  readonly nodeEnv: "development" | "production";
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly host: string;
  readonly port: number;
  readonly databaseUrl: string;
  /**
   * `api`: only the HTTP API; a separate worker process runs the runs (Redis queue and events).
   * `standalone`: one process does both, with an in-memory queue and event bus (no Redis).
   */
  readonly mode: "api" | "standalone";
  /** Present in `api` mode only. */
  readonly redisUrl?: string;
  /** Present in `standalone` mode only. */
  readonly llm?:
    | { readonly provider: "fake" }
    | { readonly provider: "gemini"; readonly apiKey: string; readonly model: string };
  readonly systemPrompt: string;
  /** MVP: one shared secret the front sends as `Authorization: Bearer <key>`. */
  readonly apiKey: string;
  /** Browser origins allowed to call the API. `*` is allowed outside production only. */
  readonly corsOrigins: readonly string[];
  /** MVP: the single tenant and bot every request uses. The worker must use the same ids. */
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  readonly sseHeartbeatMs: number;
  /**
   * 32 random bytes, base64: encrypts the companies' provider keys before they reach the database.
   * Optional so the service still starts without it; saving a key is then refused, never stored plain.
   */
  readonly secretsKek?: string;
  /**
   * DEVELOPMENT ONLY (`EGRESS_ALLOW_LOCAL=1`): lets a skill call plain http and local addresses, to
   * try one against a server on this machine. Refused in production.
   */
  readonly egressAllowLocal: boolean;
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
  const mode = oneOf("RUN_MODE", ["api", "standalone"], "api");
  const redisUrl = mode === "api" ? url("REDIS_URL", ["redis:", "rediss:"]) : undefined;
  const provider = oneOf("LLM_PROVIDER", ["gemini", "fake"], "gemini");
  const geminiKey = env["GEMINI_API_KEY"] ?? "";
  if (mode === "standalone" && provider === "gemini" && geminiKey === "") {
    errors.push("GEMINI_API_KEY is required when LLM_PROVIDER is gemini");
  }
  const sseHeartbeatMs = integer("SSE_HEARTBEAT_MS", 15_000, 10, 120_000);

  // The key that encrypts the companies' provider keys: 32 bytes, base64. Optional, but if it is
  // set it must be right: a wrong one would silently store keys nobody can open later.
  const secretsKek = env["SECRETS_KEK"] ?? "";
  if (secretsKek !== "" && Buffer.from(secretsKek, "base64").length !== 32) {
    errors.push("SECRETS_KEK must be 32 random bytes, base64 encoded");
  }

  const egressAllowLocal = env["EGRESS_ALLOW_LOCAL"] === "1";
  if (egressAllowLocal && nodeEnv === "production") {
    errors.push("EGRESS_ALLOW_LOCAL must not be set in production");
  }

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
      mode,
      ...(redisUrl === undefined ? {} : { redisUrl }),
      ...(mode === "standalone"
        ? {
            llm:
              provider === "fake"
                ? ({ provider: "fake" } as const)
                : ({
                    provider: "gemini",
                    apiKey: geminiKey,
                    model: env["GEMINI_MODEL"] ?? "gemini-2.5-flash",
                  } as const),
          }
        : {}),
      systemPrompt:
        env["BOT_SYSTEM_PROMPT"] ??
        "You are a helpful assistant. Answer briefly and in the user's language.",
      apiKey,
      corsOrigins,
      tenantId: asTenantId(tenantId),
      botVersionId: asBotVersionId(botVersionId),
      sseHeartbeatMs,
      egressAllowLocal,
      ...(secretsKek === "" ? {} : { secretsKek }),
    },
  };
}

export const loadConfigFromProcess = (): ConfigResult => loadConfig(process.env);

/** The migration command is the only consumer of the owner connection. */
export function migrationDatabaseUrl(): string | undefined {
  return process.env["DATABASE_MIGRATION_URL"];
}

/** What the `create:super` command needs: the platform account and the database it goes to. */
export function superAccountFromProcess(): {
  email: string;
  password: string;
  databaseUrl: string;
} {
  return {
    databaseUrl: process.env["DATABASE_URL"] ?? "",
    email: process.env["SUPER_EMAIL"] ?? "",
    password: process.env["SUPER_PASSWORD"] ?? "",
  };
}
