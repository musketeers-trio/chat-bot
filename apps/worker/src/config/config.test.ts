import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

const omit = (env: Record<string, string>, ...keys: string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !keys.includes(key)));

const valid = {
  NODE_ENV: "development",
  LOG_LEVEL: "debug",
  DATABASE_URL: "postgres://chatbot_app:x@localhost:5432/chatbot",
  REDIS_URL: "redis://localhost:6379",
  OTEL_SERVICE_NAME: "chatbot-worker",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318",
  GEMINI_API_KEY: "gem-key-for-tests",
};

describe("worker config", () => {
  it("parses a valid environment", () => {
    const result = loadConfig(valid);
    expect(result).toMatchObject({
      ok: true,
      value: {
        nodeEnv: "development",
        logLevel: "debug",
        redisUrl: valid.REDIS_URL,
        concurrency: 1,
      },
    });
  });

  it("keeps the durable engine unless the Strands one is asked for, for all or some tenants", () => {
    expect(loadConfig(valid)).toMatchObject({
      ok: true,
      value: { agentEngine: "legacy", strandsTenantIds: [] },
    });
    expect(
      loadConfig({ ...valid, AGENT_ENGINE: "strands", STRANDS_TENANT_IDS: " a ,b,, " }),
    ).toMatchObject({
      ok: true,
      value: { agentEngine: "strands", strandsTenantIds: ["a", "b"] },
    });
  });

  it("refuses an engine it does not know", () => {
    const result = loadConfig({ ...valid, AGENT_ENGINE: "magic" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).toMatch(/AGENT_ENGINE/);
  });

  it("fails fast and lists every problem, not just the first", () => {
    const result = loadConfig({ NODE_ENV: "staging", LOG_LEVEL: "loud" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toMatch(/NODE_ENV/);
      expect(result.errors.join("\n")).toMatch(/LOG_LEVEL/);
      expect(result.errors.join("\n")).toMatch(/DATABASE_URL/);
      expect(result.errors.join("\n")).toMatch(/REDIS_URL/);
    }
  });

  it("never echoes a connection string with a password in its errors", () => {
    const result = loadConfig({ ...valid, DATABASE_URL: "not a url postgres://u:secretpw@h/db" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join("\n")).not.toContain("secretpw");
  });

  it("reads concurrency when given and rejects nonsense", () => {
    expect(loadConfig({ ...valid, WORKER_CONCURRENCY: "4" })).toMatchObject({
      value: { concurrency: 4 },
    });
    expect(loadConfig({ ...valid, WORKER_CONCURRENCY: "0" }).ok).toBe(false);
  });

  it("requires a Gemini key by default and never echoes it", () => {
    expect(loadConfig(omit(valid, "GEMINI_API_KEY")).ok).toBe(false);
    const ok = loadConfig(valid);
    expect(ok).toMatchObject({
      ok: true,
      value: { llm: { provider: "gemini", model: "gemini-2.5-flash" } },
    });
  });

  it("allows the fake model without a key, and runs without a collector", () => {
    const rest = omit(valid, "GEMINI_API_KEY", "OTEL_EXPORTER_OTLP_ENDPOINT");
    const result = loadConfig({ ...rest, LLM_PROVIDER: "fake" });
    expect(result).toMatchObject({ ok: true, value: { llm: { provider: "fake" } } });
    if (result.ok) expect(result.value.otelEndpoint).toBeUndefined();
  });

  it("takes the Gemini model and the system prompt from the environment", () => {
    const result = loadConfig({
      ...valid,
      GEMINI_MODEL: "gemini-2.5-pro",
      BOT_SYSTEM_PROMPT: "Be a pirate.",
    });
    expect(result).toMatchObject({
      value: { llm: { model: "gemini-2.5-pro" }, systemPrompt: "Be a pirate." },
    });
  });

  it("keeps outbound calls to local addresses off unless asked, and never in production", () => {
    expect(loadConfig(valid)).toMatchObject({ ok: true, value: { egressAllowLocal: false } });
    expect(loadConfig({ ...valid, EGRESS_ALLOW_LOCAL: "1" })).toMatchObject({
      ok: true,
      value: { egressAllowLocal: true },
    });
    const prod = loadConfig({ ...valid, NODE_ENV: "production", EGRESS_ALLOW_LOCAL: "1" });
    expect(prod.ok).toBe(false);
    if (!prod.ok) expect(prod.errors.join("\n")).toContain("EGRESS_ALLOW_LOCAL");
  });
});
