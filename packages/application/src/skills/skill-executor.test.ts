import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import { asCallId, asInstant, type RunId } from "@chatbot/domain";
import type {
  CompanyOfRun,
  SecretBox,
  SkillInvocation,
  SkillInvoker,
  SkillRecord,
} from "@chatbot/ports";
import { InMemorySkillRegistry } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { executeRun } from "../run-engine/execute-run";
import { createWorld } from "../testing/world.testkit";
import { createRunToolsResolver, createSkillExecutor } from "./skill-executor";

const COMPANY = "company-1";
const OTHER = "company-2";

const secrets: SecretBox = {
  seal: (plain, aad) => `sealed:${aad}:${plain}`,
  open: (sealed, aad) => {
    const prefix = `sealed:${aad}:`;
    if (!sealed.startsWith(prefix)) throw new Error("wrong key");
    return sealed.slice(prefix.length);
  },
};

const skill = (over: Partial<SkillRecord> = {}): SkillRecord => ({
  id: "skill-1",
  companyId: COMPANY,
  slug: "create_service",
  description: "Creates a service. Use it when a tow is requested.",
  url: "https://api.example.com/v1/services",
  kind: "http",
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
  idempotent: false,
  enabled: true,
  version: 2,
  sealedSecret: secrets.seal("whsec_abc", "skill-1"),
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

async function setup(owner: ReturnType<CompanyOfRun> extends Promise<infer T> ? T : never) {
  const world = createWorld({ script: scripts.plainAnswer("ok") });
  const runId: RunId = await world.send(await world.conversation(), "hi");
  const run = await world.run(runId);
  if (run === undefined) throw new Error("the run was not created");
  const registry = new InMemorySkillRegistry();
  const invoked: SkillInvocation[] = [];
  const invoker: SkillInvoker = {
    invoke: (i) => {
      invoked.push(i);
      return Promise.resolve({ outcome: { ok: true, data: { id: 7 } }, durationMs: 1 });
    },
  };
  const companyOf: CompanyOfRun = () => Promise.resolve(owner);
  const executor = createSkillExecutor({
    persistence: world.persistence,
    companyOf,
    registry,
    secrets,
    invoker,
    clock: world.clock,
  });
  const giveCredential = (sealed: string, expiresAt: number) =>
    world.persistence.withTenant(world.tenantId, (r) =>
      r.endUserCredentials.put(run.conversationId, { sealed, expiresAt: asInstant(expiresAt) }),
    );
  const call = (over: Record<string, unknown> = {}) => ({
    tenantId: world.tenantId,
    runId,
    stepIndex: 0,
    callId: "call_1" as never,
    skill: "create_service",
    arguments: { address: "Calle 1" },
    idempotencyKey: "run:0:call_1",
    ...over,
  });
  return { world, run, registry, invoked, executor, companyOf, call, giveCredential };
}

describe("createSkillExecutor", () => {
  it("calls the company's own enabled skill with the opened secret and a stable message id", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(skill());
    const result = await t.executor.execute(t.call());
    expect(result).toEqual({ ok: true, data: { id: 7 } });
    expect(t.invoked).toHaveLength(1);
    expect(t.invoked[0]).toMatchObject({
      url: "https://api.example.com/v1/services",
      kind: "http",
      method: "POST",
      secret: "whsec_abc",
      slug: "create_service",
      version: 2,
      arguments: { address: "Calle 1" },
      mode: "live",
      callId: "call_1",
      messageId: "run:0:call_1",
      runId: t.run.id,
      conversationId: t.run.conversationId,
    });
  });

  it("answers 'not allowed' without calling anyone for an unknown, disabled or foreign skill", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(skill({ id: "s-off", slug: "disabled_one", enabled: false }));
    await t.registry.insert(skill({ id: "s-other", slug: "theirs", companyId: OTHER }));
    for (const name of ["missing", "disabled_one", "theirs"]) {
      const result = await t.executor.execute(t.call({ skill: name }));
      expect([name, result.ok]).toEqual([name, false]);
      if (!result.ok) expect(result.error.code).toBe("skill.error.not_allowed");
    }
    expect(t.invoked).toHaveLength(0);
  });

  it("answers 'not allowed' when the run belongs to no company", async () => {
    const t = await setup(undefined);
    await t.registry.insert(skill());
    const result = await t.executor.execute(t.call());
    expect(result.ok).toBe(false);
    expect(t.invoked).toHaveLength(0);
  });

  it("returns a schema error, without calling, when the arguments do not fit", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(skill());
    const result = await t.executor.execute(t.call({ arguments: { address: 5 } }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("skill.error.schema");
      expect(result.error.details).toMatchObject({ direction: "input" });
    }
    expect(t.invoked).toHaveLength(0);
  });

  it("throws when the stored secret cannot be opened (a platform failure, never shown to the model)", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(skill({ sealedSecret: "garbage" }));
    await expect(t.executor.execute(t.call())).rejects.toThrow();
    expect(t.invoked).toHaveLength(0);
  });
});

describe("createSkillExecutor: the person's credential", () => {
  const reader = (over: Partial<SkillRecord> = {}) =>
    skill({
      slug: "find_service",
      id: "skill-2",
      method: "GET",
      access: "read",
      auth: "user_token",
      url: "https://api.example.com/v1/services",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
      sealedSecret: secrets.seal("whsec_abc", "skill-2"),
      ...over,
    });
  const owner = { companyId: COMPANY, viaConsole: false };

  it("opens the conversation's credential and hands it to the skill that asked for it", async () => {
    const t = await setup(owner);
    await t.registry.insert(reader());
    await t.giveCredential(
      secrets.seal("1|person-token", t.run.conversationId),
      t.world.clock.now() + 60_000,
    );
    const result = await t.executor.execute(t.call({ skill: "find_service", arguments: {} }));
    expect(result.ok).toBe(true);
    expect(t.invoked[0]?.bearerToken).toBe("1|person-token");
  });

  it("does not even look for a credential for a skill that did not ask for one", async () => {
    const t = await setup(owner);
    await t.registry.insert(skill());
    await t.giveCredential(
      secrets.seal("1|person-token", t.run.conversationId),
      t.world.clock.now() + 60_000,
    );
    await t.executor.execute(t.call());
    expect(t.invoked[0]?.bearerToken).toBeUndefined();
  });

  it("tells the model the person's session is missing, expired or unreadable, without calling", async () => {
    const cases: [string, (t: Awaited<ReturnType<typeof setup>>) => Promise<void>][] = [
      ["missing", () => Promise.resolve()],
      [
        "expired",
        (t) => t.giveCredential(secrets.seal("tok", t.run.conversationId), t.world.clock.now() - 1),
      ],
      ["unreadable", (t) => t.giveCredential("garbage", t.world.clock.now() + 60_000)],
      [
        "sealed for another conversation",
        (t) =>
          t.giveCredential(secrets.seal("tok", "other-conversation"), t.world.clock.now() + 60_000),
      ],
    ];
    for (const [name, arrange] of cases) {
      const t = await setup(owner);
      await t.registry.insert(reader());
      await arrange(t);
      const result = await t.executor.execute(t.call({ skill: "find_service", arguments: {} }));
      expect([name, result.ok]).toEqual([name, false]);
      if (!result.ok) expect(result.error.code).toBe("skill.error.auth_required");
      expect(t.invoked).toHaveLength(0);
    }
  });

  it("runs a skill that needs confirmation only when the engine says the person confirmed", async () => {
    const t = await setup(owner);
    await t.registry.insert(reader({ method: "POST", access: "write", confirm: true }));
    await t.giveCredential(secrets.seal("tok", t.run.conversationId), t.world.clock.now() + 60_000);
    const refused = await t.executor.execute(t.call({ skill: "find_service", arguments: {} }));
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe("skill.error.approval_required");
    expect(t.invoked).toHaveLength(0);
    const allowed = await t.executor.execute(
      t.call({ skill: "find_service", arguments: {}, approved: true }),
    );
    expect(allowed.ok).toBe(true);
    expect(t.invoked[0]?.bearerToken).toBe("tok");
  });

  it("does not ask for confirmation of a skill that does not need it", async () => {
    const t = await setup(owner);
    await t.registry.insert(skill());
    expect((await t.executor.execute(t.call())).ok).toBe(true);
  });
});

describe("createRunToolsResolver", () => {
  it("offers only the enabled skills of the run's company, by slug", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(skill());
    await t.registry.insert(skill({ id: "s2", slug: "off", enabled: false }));
    await t.registry.insert(skill({ id: "s3", slug: "theirs", companyId: OTHER }));
    const tools = await createRunToolsResolver({ companyOf: t.companyOf, registry: t.registry })(
      t.run,
    );
    expect(tools.map((x) => x.name)).toEqual(["create_service"]);
    expect(tools[0]).toMatchObject({
      description: "Creates a service. Use it when a tow is requested.",
      inputSchema: skill().inputSchema,
    });
  });

  it("marks the skills that need confirmation, so the run pauses before they run", async () => {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(
      skill({ id: "w", slug: "writes_as_person", auth: "user_token", confirm: true }),
    );
    await t.registry.insert(
      skill({
        id: "r",
        slug: "reads_as_person",
        auth: "user_token",
        method: "GET",
        access: "read",
      }),
    );
    await t.registry.insert(skill({ id: "n", slug: "writes_signed" }));
    const tools = await createRunToolsResolver({ companyOf: t.companyOf, registry: t.registry })(
      t.run,
    );
    expect(tools.map((x) => [x.name, x.requiresApproval ?? false]).sort()).toEqual([
      ["reads_as_person", false],
      ["writes_as_person", true],
      ["writes_signed", false],
    ]);
  });

  it("offers nothing to a run that belongs to no company", async () => {
    const t = await setup(undefined);
    await t.registry.insert(skill());
    const tools = await createRunToolsResolver({ companyOf: t.companyOf, registry: t.registry })(
      t.run,
    );
    expect(tools).toEqual([]);
  });
});

describe("a write as the person, from the model to the company's API", () => {
  const writer = () =>
    skill({
      slug: "create_service",
      auth: "user_token",
      confirm: true,
      method: "POST",
      access: "write",
    });

  async function arrange(withCredential: boolean) {
    const t = await setup({ companyId: COMPANY, viaConsole: false });
    await t.registry.insert(writer());
    if (withCredential) {
      await t.giveCredential(
        secrets.seal("1|person-token", t.run.conversationId),
        t.world.clock.now() + 60_000,
      );
    }
    const resolveTools = createRunToolsResolver({ companyOf: t.companyOf, registry: t.registry });
    const deps = { ...t.world.deps, skills: t.executor, resolveTools };
    const decide = () =>
      t.world.persistence.withTenant(t.world.tenantId, async (r) => {
        await r.approvals.decide(t.run.id, asCallId("call-1-1"), {
          status: "approved",
          decidedAt: t.world.clock.now(),
          decidedBy: "user:ana",
        });
        await r.runs.transition(t.run.id, "requires_action", "resume");
      });
    return { t, deps, decide };
  }

  it("pauses first, and calls the API with the person's token only after they confirm", async () => {
    const { t, deps, decide } = await arrange(true);
    // The fake model asks for the skill the company registered.
    const scripted = {
      ...deps,
      llm: new FakeLlmProvider(
        scripts.requiresApproval("create_service", { address: "Calle 1" }, "Done."),
      ),
    };
    expect(await executeRun(scripted, { tenantId: t.world.tenantId, runId: t.run.id })).toEqual({
      kind: "requires_action",
    });
    expect(t.invoked).toHaveLength(0);

    await decide();
    expect(await executeRun(scripted, { tenantId: t.world.tenantId, runId: t.run.id })).toEqual({
      kind: "completed",
    });
    expect(t.invoked).toHaveLength(1);
    expect(t.invoked[0]).toMatchObject({
      kind: "http",
      method: "POST",
      bearerToken: "1|person-token",
      arguments: { address: "Calle 1" },
    });
  });

  it("tells the model the session expired, instead of calling, when there is no credential", async () => {
    const { t, deps, decide } = await arrange(false);
    const scripted = {
      ...deps,
      llm: new FakeLlmProvider(
        scripts.requiresApproval("create_service", { address: "Calle 1" }, "Please sign in again."),
      ),
    };
    await executeRun(scripted, { tenantId: t.world.tenantId, runId: t.run.id });
    await decide();
    expect(await executeRun(scripted, { tenantId: t.world.tenantId, runId: t.run.id })).toEqual({
      kind: "completed",
    });
    expect(t.invoked).toHaveLength(0);
    const items = await t.world.persistence.withTenant(t.world.tenantId, (r) =>
      r.items.list(t.run.conversationId),
    );
    expect(items.find((i) => i.type === "tool_result")).toMatchObject({
      outcome: { kind: "error", error: { code: "skill.error.auth_required" } },
    });
  });
});
