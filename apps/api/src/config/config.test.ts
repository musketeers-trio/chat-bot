import { describe, expect, it } from "vitest";

import { loadConfig } from "./config";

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
});
