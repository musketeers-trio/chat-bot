import { asCallId, type JsonObject } from "@chatbot/domain";
import type {
  CompanyOfRun,
  SecretBox,
  SkillCall,
  SkillInvocation,
  SkillInvocationResult,
  SkillInvoker,
  SkillRecord,
} from "@chatbot/ports";
import {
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

async function setup(opts: { skills?: SkillRecord[]; company?: string | undefined } = {}) {
  const persistence = new InMemoryPersistence();
  await persistence.withTenant(TENANT_A, async (r) => {
    await r.conversations.create(sampleConversation());
    await r.runs.create(sampleRun());
  });
  const registry = new InMemorySkillRegistry();
  for (const s of opts.skills ?? [skill()]) await registry.insert(s);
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
  });
  return { executor, seen, registry };
}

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
