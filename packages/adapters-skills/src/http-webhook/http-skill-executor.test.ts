import { asCallId, asEndUserId, asInstant, type JsonObject } from "@chatbot/domain";
import type {
  CompanyOfRun,
  SecretBox,
  SkillCall,
  SkillInvocation,
  SkillInvocationResult,
  SkillInvoker,
  SkillRecord,
  McpServerRecord,
} from "@chatbot/ports";
import {
  FakeClock,
  InMemoryMcpServerRegistry,
  InMemoryPersistence,
  InMemorySkillRegistry,
  RUN_1,
  TENANT_A,
  sampleConversation,
  sampleRun,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { HttpSkillExecutor } from "./http-skill-executor";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";

const box: SecretBox = {
  seal: (plain, aad) => `sealed:${aad}:${plain}`,
  open: (sealed, aad) => {
    const prefix = `sealed:${aad}:`;
    if (!sealed.startsWith(prefix)) throw new Error("wrong aad");
    return sealed.slice(prefix.length);
  },
};

const skill = (over: Partial<SkillRecord> = {}): SkillRecord => ({
  id: "skill-1",
  companyId: COMPANY,
  slug: "crear_servicio",
  description: "d",
  url: "https://sos.example.com/hook",
  kind: "webhook",
  method: "POST",
  access: "write",
  auth: "none",
  confirm: false,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { address: { type: "string" } },
    required: ["address"],
  },
  timeoutMs: 5_000,
  idempotent: true,
  enabled: true,
  version: 2,
  sealedSecret: box.seal("whsec_real", "skill-1"),
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const call = (over: Partial<SkillCall> = {}): SkillCall => ({
  tenantId: TENANT_A,
  runId: RUN_1,
  stepIndex: 0,
  callId: asCallId("call-1"),
  skill: "crear_servicio",
  arguments: { address: "Calle 1" },
  idempotencyKey: `${RUN_1}:0:call-1`,
  ...over,
});

const SERVER = "server-1";
const mcpSkill = (over: Partial<SkillRecord> = {}): SkillRecord =>
  skill({
    id: "skill-mcp",
    slug: "crm__get_customer",
    url: "https://old.example.com/mcp",
    kind: "mcp",
    sealedSecret: "",
    confirm: false,
    mcp: { serverId: SERVER, tool: "get-customer" },
    ...over,
  });

async function setup(
  opts: {
    skills?: SkillRecord[];
    company?: string | undefined;
    servers?: McpServerRecord[];
    endUserId?: string;
  } = {},
) {
  const clock = new FakeClock(1_700_000_000_000);
  const persistence = new InMemoryPersistence();
  await persistence.withTenant(TENANT_A, async (r) => {
    await r.conversations.create(
      sampleConversation(
        opts.endUserId === undefined ? {} : { endUserId: asEndUserId(opts.endUserId) },
      ),
    );
    await r.runs.create(sampleRun());
  });
  const registry = new InMemorySkillRegistry();
  for (const s of opts.skills ?? [skill()]) await registry.insert(s);
  const mcpServers = new InMemoryMcpServerRegistry(registry);
  for (const server of opts.servers ?? []) await mcpServers.insert(server);
  const seen: SkillInvocation[] = [];
  const invoker: SkillInvoker = {
    invoke(invocation): Promise<SkillInvocationResult> {
      seen.push(invocation);
      return Promise.resolve({ outcome: { ok: true, data: { id: "s1" } }, durationMs: 1 });
    },
  };
  const companyOf: CompanyOfRun = () =>
    Promise.resolve(
      "company" in opts && opts.company === undefined
        ? undefined
        : { companyId: opts.company ?? COMPANY, viaConsole: true },
    );
  const executor = new HttpSkillExecutor({
    persistence,
    companyOf,
    registry,
    secrets: box,
    invoker,
    clock,
    mcpServers,
  });
  const credential = (sealed: string, expiresAt: number) =>
    persistence.withTenant(TENANT_A, (r) =>
      r.endUserCredentials.put(sampleConversation().id, {
        sealed,
        expiresAt: asInstant(expiresAt),
      }),
    );
  return { executor, seen, registry, clock, credential };
}

const server = (over: Partial<McpServerRecord> = {}): McpServerRecord => ({
  id: SERVER,
  companyId: COMPANY,
  slug: "crm",
  url: "https://mcp.sos.example.com/mcp",
  sealedToken: box.seal("tok-1", SERVER),
  apiKeyId: null,
  protocolVersion: "2025-11-25",
  syncedAt: 1,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe("HttpSkillExecutor: MCP skills", () => {
  it("calls the tool on the server's current URL with its opened token and protocol", async () => {
    const { executor, seen } = await setup({ skills: [mcpSkill()], servers: [server()] });
    const out = await executor.execute(call({ skill: "crm__get_customer" }));
    expect(out).toEqual({ ok: true, data: { id: "s1" } });
    expect(seen[0]).toMatchObject({
      kind: "mcp",
      url: "https://mcp.sos.example.com/mcp",
      bearerToken: "tok-1",
      secret: "",
      mcp: { tool: "get-customer", protocolVersion: "2025-11-25" },
      messageId: `${RUN_1}:0:call-1`,
    });
  });

  it("passes on the end user id the company gave when it opened the conversation", async () => {
    const { executor, seen } = await setup({
      skills: [mcpSkill()],
      servers: [server()],
      endUserId: "123",
    });
    await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen[0]?.endUserId).toBe("123");
  });

  it("passes no end user id when the conversation has none", async () => {
    const { executor, seen } = await setup({ skills: [mcpSkill()], servers: [server()] });
    await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen[0]).not.toHaveProperty("endUserId");
  });

  it("sends no token for a server without one", async () => {
    const { executor, seen } = await setup({
      skills: [mcpSkill()],
      servers: [server({ sealedToken: null, protocolVersion: null })],
    });
    await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen[0]?.bearerToken).toBeUndefined();
    expect(seen[0]?.mcp).toEqual({ tool: "get-customer" });
  });

  it("does not call a server whose API key is revoked or off for MCP, and says why", async () => {
    const { executor, seen } = await setup({
      skills: [mcpSkill()],
      servers: [server({ apiKeyId: "key-1", sealedToken: null })],
    });
    const out = await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen).toHaveLength(0);
    expect(out).toMatchObject({ ok: false, error: { code: "skill.error.paused" } });
  });

  it("treats a tool whose server is gone as unknown, without calling anything", async () => {
    const { executor, seen } = await setup({ skills: [mcpSkill()] });
    const out = await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen).toHaveLength(0);
    expect(out).toMatchObject({ ok: false, error: { code: "skill.error.unknown" } });
  });

  it("still waits for the person's confirmation when the tool asks for it", async () => {
    const { executor, seen } = await setup({
      skills: [mcpSkill({ confirm: true })],
      servers: [server()],
    });
    const out = await executor.execute(call({ skill: "crm__get_customer" }));
    expect(seen).toHaveLength(0);
    expect(out).toMatchObject({ ok: false, error: { code: "skill.error.approval_required" } });
  });
});

describe("HttpSkillExecutor", () => {
  it("calls the company's skill with the opened secret and a webhook-id that survives a retry", async () => {
    const { executor, seen } = await setup();
    const out = await executor.execute(call());
    expect(out).toEqual({ ok: true, data: { id: "s1" } });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      url: "https://sos.example.com/hook",
      secret: "whsec_real",
      slug: "crear_servicio",
      version: 2,
      arguments: { address: "Calle 1" },
      mode: "live",
      callId: "call-1",
      messageId: `${RUN_1}:0:call-1`,
      runId: RUN_1,
      conversationId: sampleConversation().id,
      idempotent: true,
      timeoutMs: 5_000,
    });
  });

  it("returns skill.error.schema, without any network call, when the model's arguments do not fit", async () => {
    const { executor, seen } = await setup();
    const bad = { address: 5 } as unknown as JsonObject;
    const out = await executor.execute(call({ arguments: bad }));
    expect(seen).toHaveLength(0);
    expect(out).toMatchObject({
      ok: false,
      error: { code: "skill.error.schema", details: { direction: "input" } },
    });
  });

  it("answers an unknown or disabled skill as data, never calling anything", async () => {
    const off = await setup({ skills: [skill({ enabled: false })] });
    expect(await off.executor.execute(call())).toMatchObject({
      ok: false,
      error: { code: "skill.error.unknown" },
    });
    const none = await setup({ skills: [] });
    expect(await none.executor.execute(call())).toMatchObject({
      ok: false,
      error: { code: "skill.error.unknown" },
    });
    expect(off.seen.length + none.seen.length).toBe(0);
  });

  it("tells the model, in a fixed message, that a skill that does not exist is not available and must not be worked around", async () => {
    const { executor } = await setup({ skills: [] });
    const out = await executor.execute(call({ skill: "crear_inmueble" }));
    expect(out).toMatchObject({ ok: false, error: { code: "skill.error.unknown" } });
    const message = out.ok ? "" : out.error.message;
    expect(message).toContain('"crear_inmueble"');
    expect(message).toContain("not available");
    expect(message).toContain("tell the person");
  });

  it("does not reach another company's skill", async () => {
    const { executor, seen } = await setup({
      skills: [skill({ companyId: "00000000-0000-4000-8000-0000000000c2" })],
    });
    expect(await executor.execute(call())).toMatchObject({
      ok: false,
      error: { code: "skill.error.unknown" },
    });
    expect(seen).toHaveLength(0);
  });

  it("answers as unknown when the run belongs to no company", async () => {
    const { executor, seen } = await setup({ company: undefined });
    expect(await executor.execute(call())).toMatchObject({ ok: false });
    expect(seen).toHaveLength(0);
  });

  it("throws, so the job is retried, when the stored secret cannot be opened", async () => {
    const { executor } = await setup({ skills: [skill({ sealedSecret: "garbage" })] });
    await expect(executor.execute(call())).rejects.toThrow();
  });

  it("throws when the run cannot be found", async () => {
    const { executor } = await setup();
    await expect(executor.execute(call({ runId: "missing" as typeof RUN_1 }))).rejects.toThrow();
  });
});

describe("HttpSkillExecutor: the person's credential and confirmation", () => {
  const reader = (over: Partial<SkillRecord> = {}) =>
    skill({
      kind: "http",
      method: "GET",
      access: "read",
      auth: "user_token",
      url: "https://api.sos.example.com/v1/services",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
      ...over,
    });
  const sealedFor = (token: string) => box.seal(token, sampleConversation().id);

  it("passes the skill's kind and method to the invoker", async () => {
    const { executor, seen } = await setup({ skills: [reader({ auth: "none" })] });
    await executor.execute(call({ arguments: {} }));
    expect(seen[0]).toMatchObject({ kind: "http", method: "GET" });
  });

  it("opens the conversation's credential and hands it to the skill that asked for it", async () => {
    const { executor, seen, clock, credential } = await setup({ skills: [reader()] });
    await credential(sealedFor("1|person-token"), clock.now() + 60_000);
    expect((await executor.execute(call({ arguments: {} }))).ok).toBe(true);
    expect(seen[0]?.bearerToken).toBe("1|person-token");
  });

  it("does not look for a credential for a skill that did not ask for one", async () => {
    const { executor, seen, clock, credential } = await setup();
    await credential(sealedFor("1|person-token"), clock.now() + 60_000);
    await executor.execute(call());
    expect(seen[0]?.bearerToken).toBeUndefined();
  });

  it("says the session is missing, expired, unreadable or from another conversation, without calling", async () => {
    const cases: [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<void>][] = [
      ["missing", () => Promise.resolve()],
      ["expired", (t) => t.credential(sealedFor("tok"), t.clock.now() - 1)],
      ["unreadable", (t) => t.credential("garbage", t.clock.now() + 60_000)],
      [
        "another conversation",
        (t) => t.credential(box.seal("tok", "other-conversation"), t.clock.now() + 60_000),
      ],
    ];
    for (const [name, arrange] of cases) {
      const t = await setup({ skills: [reader()] });
      await arrange(t);
      const out = await t.executor.execute(call({ arguments: {} }));
      expect([name, out.ok]).toEqual([name, false]);
      if (!out.ok) expect(out.error.code).toBe("skill.error.auth_required");
      expect(t.seen).toHaveLength(0);
    }
  });

  it("runs a skill that needs confirmation only when the engine says the person confirmed", async () => {
    const t = await setup({ skills: [reader({ method: "POST", access: "write", confirm: true })] });
    await t.credential(sealedFor("tok"), t.clock.now() + 60_000);
    const refused = await t.executor.execute(call({ arguments: {} }));
    expect(refused).toMatchObject({ ok: false, error: { code: "skill.error.approval_required" } });
    expect(t.seen).toHaveLength(0);
    const allowed = await t.executor.execute(call({ arguments: {}, approved: true }));
    expect(allowed.ok).toBe(true);
    expect(t.seen[0]?.bearerToken).toBe("tok");
  });
});
