export interface WorkerConfig {
  readonly nodeEnv: "development" | "production";
  readonly logLevel: "debug" | "info" | "warn" | "error";
  readonly databaseUrl: string;
  readonly redisUrl: string;
  readonly otelServiceName: string;
  /** Unset means no collector: spans are dropped. */
  readonly otelEndpoint?: string;
  /** Runs executed at the same time by this process. */
  readonly concurrency: number;
  readonly llm:
    | { readonly provider: "fake" }
    | { readonly provider: "gemini"; readonly apiKey: string; readonly model: string };
  /** MVP: the one bot every conversation uses. F6 replaces this with versioned bots. */
  readonly systemPrompt: string;
  /** 32 random bytes, base64: opens the companies' stored provider keys. Same value as the API's. */
  readonly secretsKek?: string;
  /**
   * DEVELOPMENT ONLY (`EGRESS_ALLOW_LOCAL=1`): lets a skill call plain http and local addresses, to
   * try one against a server on this machine. Refused in production.
   */
  readonly egressAllowLocal: boolean;
  /** Which engine runs the agent loop. `legacy` is the durable engine in `application`. */
  readonly agentEngine: "legacy" | "strands";
  /** With `strands`: only these tenants use it. Empty means every tenant. */
  readonly strandsTenantIds: readonly string[];
}

export type ConfigResult =
  | { readonly ok: true; readonly value: WorkerConfig }
  | { readonly ok: false; readonly errors: readonly string[] };

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The only place the worker's environment is read and validated. Fails fast with every problem
 * at once. Error messages name the variable, never its value (connection strings hold passwords).
 */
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
      // falls through to the error below
    }
    errors.push(`${name} must be a URL with protocol ${protocols.join(" or ")}`);
    return "";
  };

  const nodeEnv = oneOf("NODE_ENV", ["development", "production"], "development");
  const logLevel = oneOf("LOG_LEVEL", ["debug", "info", "warn", "error"], "info");
  const databaseUrl = url("DATABASE_URL", ["postgres:", "postgresql:"]);
  const redisUrl = url("REDIS_URL", ["redis:", "rediss:"]);
  const otelEndpoint =
    env["OTEL_EXPORTER_OTLP_ENDPOINT"] === undefined || env["OTEL_EXPORTER_OTLP_ENDPOINT"] === ""
      ? undefined
      : url("OTEL_EXPORTER_OTLP_ENDPOINT", ["http:", "https:"]);
  const provider = oneOf("LLM_PROVIDER", ["gemini", "fake"], "gemini");
  const geminiKey = env["GEMINI_API_KEY"] ?? "";
  if (provider === "gemini" && geminiKey === "") {
    errors.push("GEMINI_API_KEY is required when LLM_PROVIDER is gemini");
  }
  const secretsKek = env["SECRETS_KEK"] ?? "";
  if (secretsKek !== "" && Buffer.from(secretsKek, "base64").length !== 32) {
    errors.push("SECRETS_KEK must be 32 random bytes, base64 encoded");
  }
  const egressAllowLocal = env["EGRESS_ALLOW_LOCAL"] === "1";
  if (egressAllowLocal && nodeEnv === "production") {
    errors.push("EGRESS_ALLOW_LOCAL must not be set in production");
  }
  const otelServiceName = env["OTEL_SERVICE_NAME"] ?? "chatbot-worker";
  const agentEngine = oneOf("AGENT_ENGINE", ["legacy", "strands"], "legacy");
  const strandsTenantIds = (env["STRANDS_TENANT_IDS"] ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

  const rawConcurrency = env["WORKER_CONCURRENCY"] ?? "1";
  const concurrency = Number(rawConcurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    errors.push("WORKER_CONCURRENCY must be an integer from 1 to 64");
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      nodeEnv,
      logLevel,
      databaseUrl,
      redisUrl,
      otelServiceName,
      ...(otelEndpoint === undefined ? {} : { otelEndpoint }),
      concurrency,
      llm:
        provider === "fake"
          ? { provider: "fake" }
          : {
              provider: "gemini",
              apiKey: geminiKey,
              model: env["GEMINI_MODEL"] ?? "gemini-2.5-flash",
            },
      systemPrompt:
        env["BOT_SYSTEM_PROMPT"] ??
        "You are a helpful assistant. Answer briefly and in the user's language.",
      egressAllowLocal,
      agentEngine,
      strandsTenantIds,
      ...(secretsKek === "" ? {} : { secretsKek }),
    },
  };
}

/** The one place that reads the real environment. */
export const loadConfigFromProcess = (): ConfigResult => loadConfig(process.env);
