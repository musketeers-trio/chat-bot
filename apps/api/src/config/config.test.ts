import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

const omit = (env: Record<string, string>, ...keys: string[]): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !keys.includes(key)));

const valid = {
  DATABASE_URL: "postgres://chatbot_app:x@localhost:5432/chatbot",
  REDIS_URL: "redis://localhost:6379",
  API_KEY: "a-long-enough-api-key-0123456789",
  CORS_ORIGINS: "http://localhost:5173, https://app.example.com",
};

describe("api config", () => {
  it("parses a valid environment with sensible defaults", () => {
    const result = loadConfig(valid);
    expect(result).toMatchObject({
      ok: true,
      value: {
        port: 3000,
        host: "0.0.0.0",
        corsOrigins: ["http://localhost:5173", "https://app.example.com"],
        sseHeartbeatMs: 15_000,
      },
    });
  });

  it("lists every problem at once and never echoes a secret", () => {
    const result = loadConfig({
      API_KEY: "short-secret",
      PORT: "70000",
      CORS_ORIGINS: "not-an-origin",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = result.errors.join("\n");
      for (const name of ["API_KEY", "PORT", "CORS_ORIGINS", "DATABASE_URL", "REDIS_URL"]) {
        expect(text).toContain(name);
      }
      expect(text).not.toContain("short-secret");
    }
  });

  it("refuses a wildcard origin in production", () => {
    expect(loadConfig({ ...valid, NODE_ENV: "production", CORS_ORIGINS: "*" }).ok).toBe(false);
    expect(loadConfig({ ...valid, NODE_ENV: "development", CORS_ORIGINS: "*" }).ok).toBe(true);
  });

  it("uses the default tenant and bot version ids unless overridden with uuids", () => {
    const base = loadConfig(valid);
    expect(base.ok && base.value.tenantId).toMatch(/^[0-9a-f-]{36}$/);
    expect(loadConfig({ ...valid, DEFAULT_TENANT_ID: "nope" }).ok).toBe(false);
  });

  describe("standalone mode (API and worker in one process, no Redis)", () => {
    const standalone = {
      RUN_MODE: "standalone",
      DATABASE_URL: valid.DATABASE_URL,
      API_KEY: valid.API_KEY,
      CORS_ORIGINS: valid.CORS_ORIGINS,
      GEMINI_API_KEY: "gem-key-for-tests",
    };

    it("does not need Redis, and reads the model settings", () => {
      const result = loadConfig(standalone);
      expect(result).toMatchObject({
        ok: true,
        value: {
          mode: "standalone",
          llm: { provider: "gemini", model: "gemini-2.5-flash" },
        },
      });
      expect(result.ok && result.value.redisUrl).toBeUndefined();
    });

    it("requires a Gemini key unless the fake model is chosen", () => {
      const without = omit(standalone, "GEMINI_API_KEY");
      expect(loadConfig(without).ok).toBe(false);
      expect(loadConfig({ ...without, LLM_PROVIDER: "fake" })).toMatchObject({
        ok: true,
        value: { llm: { provider: "fake" } },
      });
    });

    it("takes model and system prompt from the environment", () => {
      expect(
        loadConfig({
          ...standalone,
          GEMINI_MODEL: "gemini-2.5-pro",
          BOT_SYSTEM_PROMPT: "Be brief.",
        }),
      ).toMatchObject({ value: { llm: { model: "gemini-2.5-pro" }, systemPrompt: "Be brief." } });
    });

    it("never echoes the Gemini key in an error", () => {
      const result = loadConfig({ ...standalone, API_KEY: "short", LLM_PROVIDER: "nope" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.join("\n")).not.toContain("gem-key-for-tests");
    });
  });

  it("defaults to api mode, which still requires Redis, and rejects an unknown mode", () => {
    expect(loadConfig(valid)).toMatchObject({ value: { mode: "api" } });
    const noRedis = omit(valid, "REDIS_URL");
    const missing = loadConfig(noRedis);
    expect(missing.ok).toBe(false);
    expect(loadConfig({ ...valid, RUN_MODE: "both" }).ok).toBe(false);
  });

  it("accepts a 32-byte base64 SECRETS_KEK, rejects any other, and never echoes it", () => {
    const good = "q".repeat(43) + "=";
    expect(loadConfig({ ...valid, SECRETS_KEK: good })).toMatchObject({
      ok: true,
      value: { secretsKek: good },
    });
    expect(loadConfig(valid)).toMatchObject({ ok: true });
    const none = loadConfig(valid);
    expect(none.ok && none.value.secretsKek).toBeUndefined();
    const bad = loadConfig({ ...valid, SECRETS_KEK: "too-short" });
    expect(bad).toMatchObject({
      ok: false,
      errors: ["SECRETS_KEK must be 32 random bytes, base64 encoded"],
    });
    expect(JSON.stringify(bad)).not.toContain("too-short");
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
