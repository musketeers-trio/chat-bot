import { describe, expect, it } from "vitest";

import { createLogger } from "./logger";

function capture() {
  const lines: string[] = [];
  const logger = createLogger({
    level: "debug",
    destination: { write: (line: string) => void lines.push(line) },
  });
  return { lines, logger };
}

// One of every secret kind the platform handles (observability-and-operations.md section 3).
const SECRETS = {
  llmKey: "sk-live-ABCDEF1234567890",
  signingSecret: "whsec_signing_0123456789",
  webhookSecret: "whsec_hook_9876543210",
  authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
  endUserToken: "eut_0123456789abcdef",
  claims: "plan=gold;email=ada@example.com",
};

describe("pino logger", () => {
  it("attaches the ids it is given, on every line of a child logger", () => {
    const { lines, logger } = capture();
    logger
      .child({ tenantId: "t1", runId: "run-1", traceId: "tr-1" })
      .info("run.started", { stepIndex: 0 });
    const line = JSON.parse(lines[0] ?? "{}") as Record<string, unknown>;
    expect(line).toMatchObject({
      msg: "run.started",
      tenantId: "t1",
      runId: "run-1",
      traceId: "tr-1",
      stepIndex: 0,
    });
  });

  it("redacts every secret field, at the top level and nested, and leaves zero key patterns", () => {
    const { lines, logger } = capture();
    logger.info("call", {
      llmKey: SECRETS.llmKey,
      apiKey: SECRETS.llmKey,
      signingSecret: SECRETS.signingSecret,
      webhookSecret: SECRETS.webhookSecret,
      authorization: SECRETS.authorization,
      endUserToken: SECRETS.endUserToken,
      claims: SECRETS.claims,
      request: {
        headers: { authorization: SECRETS.authorization, "x-api-key": SECRETS.llmKey },
        body: {
          apiKey: SECRETS.llmKey,
          endUserToken: SECRETS.endUserToken,
          claims: SECRETS.claims,
        },
      },
      credential: { apiKey: SECRETS.llmKey, signingSecret: SECRETS.signingSecret },
    });
    const output = lines.join("\n");
    for (const secret of Object.values(SECRETS)) expect(output).not.toContain(secret);
    expect(output).not.toMatch(/sk-[A-Za-z0-9_-]{8,}/);
    expect(output).toContain("[REDACTED]");
  });

  it("scrubs key patterns that appear inside free text and error messages", () => {
    const { lines, logger } = capture();
    logger.error(`provider said: invalid key ${SECRETS.llmKey}`, {
      detail: `Authorization: ${SECRETS.authorization}`,
    });
    const output = lines.join("\n");
    expect(output).not.toContain("sk-live-ABCDEF1234567890");
    expect(output).not.toContain("eyJhbGciOiJIUzI1NiJ9");
  });

  it("respects the configured level", () => {
    const lines: string[] = [];
    const logger = createLogger({
      level: "warn",
      destination: { write: (l: string) => void lines.push(l) },
    });
    logger.info("hidden");
    logger.warn("shown");
    expect(lines).toHaveLength(1);
  });
});
