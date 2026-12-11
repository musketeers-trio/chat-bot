import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import { HttpSkillExecutor, createRunTools } from "@chatbot/adapters-skills";
import {
  decideApproval,
  executeRun,
  handleMessage,
  startConversation,
  type RunEngineDeps,
} from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, asBotVersionId } from "@chatbot/domain";
import type {
  CompanyOfRun,
  SecretBox,
  SkillInvocation,
  SkillInvoker,
  SkillRecord,
} from "@chatbot/ports";
import {
  FakeClock,
  FakeDigest,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  InMemoryRunQueue,
  InMemorySkillRegistry,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  SequentialIdGenerator,
  TENANT_A,
  uuidFor,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

const COMPANY = "company-1";
const BOT = asBotVersionId(uuidFor("bot"));

const secrets: SecretBox = {
  seal: (plain, aad) => `sealed:${aad}:${Array.from(plain).reverse().join("")}`,
  open: (sealed, aad) => {
    const prefix = `sealed:${aad}:`;
    if (!sealed.startsWith(prefix)) throw new Error("wrong key");
    return Array.from(sealed.slice(prefix.length)).reverse().join("");
  },
};

const writer = (): SkillRecord => ({
  id: "skill-1",
  companyId: COMPANY,
  slug: "create_service",
  description: "Creates a service. Use it when the person asks for one.",
  url: "https://api.example.com/v1/properties/{property_id}/services",
  kind: "http",
  method: "POST",
  access: "write",
  auth: "user_token",
  confirm: true,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { property_id: { type: "string" }, description: { type: "string" } },
    required: ["property_id", "description"],
  },
  timeoutMs: 5_000,
  idempotent: false,
  enabled: true,
  version: 1,
  sealedSecret: secrets.seal("whsec_abc", "skill-1"),
  createdAt: 1,
  updatedAt: 1,
});

/** The whole path: the model asks for a write, the person confirms, the company's API is called as them. */
async function setup() {
  const clock = new FakeClock();
  const ids = new SequentialIdGenerator("id");
  const persistence = new InMemoryPersistence();
  const queue = new InMemoryRunQueue();
  const registry = new InMemorySkillRegistry();
  await registry.insert(writer());
  const invoked: SkillInvocation[] = [];
  const invoker: SkillInvoker = {
    invoke: (call) => {
      invoked.push(call);
      return Promise.resolve({ outcome: { ok: true, data: { id: 7 } }, durationMs: 1 });
    },
  };
  const companyOf: CompanyOfRun = () => Promise.resolve({ companyId: COMPANY, viaConsole: false });
  const configurations = new InMemoryRunConfigurationSource();
  configurations.set({ botVersionId: BOT, systemPrompt: "s", model: "fake-model", tools: [] });
  const engine: RunEngineDeps = {
    persistence,
    llm: new FakeLlmProvider(
      scripts.requiresApproval(
        "create_service",
        { property_id: "p-7", description: "Roof leak" },
        "Done.",
      ),
    ),
    resolveTools: createRunTools({ companyOf, registry }),
    skills: new HttpSkillExecutor({ persistence, companyOf, registry, secrets, invoker, clock }),
    digest: new FakeDigest(),
    events: new InMemoryEventBus(),
    configurations,
    clock,
    ids,
    tracer: new RecordingTracer(),
    meter: new RecordingMeter(),
    logger: new RecordingLogger(),
    limits: DEFAULT_RUN_LIMITS,
  };
  const open = async (endUserToken?: { token: string }) => {
    const conversation = await startConversation(
      { persistence, clock, ids, secrets },
      { tenantId: TENANT_A, botVersionId: BOT, ...(endUserToken ? { endUserToken } : {}) },
    );
    if (!conversation.ok) throw new Error("setup");
    const sent = await handleMessage(
      { persistence, queue, clock, ids },
      { tenantId: TENANT_A, conversationId: conversation.value.id, text: "hi" },
    );
    if (!sent.ok) throw new Error("setup");
    return sent.value.runId;
  };
  const run = (runId: Parameters<typeof executeRun>[1]["runId"]) =>
    executeRun(engine, { tenantId: TENANT_A, runId });
  const approve = async (runId: Parameters<typeof executeRun>[1]["runId"]) => {
    const [pending] = await persistence.withTenant(TENANT_A, (r) => r.approvals.listByRun(runId));
    if (pending === undefined) throw new Error("nothing is waiting");
    return decideApproval(
      { persistence, queue, clock, ids },
      {
        tenantId: TENANT_A,
        runId,
        callId: pending.callId,
        decision: "approve",
        inputHash: pending.inputHash,
        decidedBy: "company:company-1",
      },
    );
  };
  return { invoked, open, run, approve, persistence };
}

describe("a write as the person, from the model to the company's API", () => {
  it("pauses first, and calls the API with the person's token only after they confirm", async () => {
    const t = await setup();
    const runId = await t.open({ token: "1|person-token" });
    expect(await t.run(runId)).toEqual({ kind: "requires_action" });
    expect(t.invoked).toHaveLength(0);

    expect((await t.approve(runId)).ok).toBe(true);
    expect(await t.run(runId)).toEqual({ kind: "completed" });
    expect(t.invoked).toHaveLength(1);
    expect(t.invoked[0]).toMatchObject({
      kind: "http",
      method: "POST",
      bearerToken: "1|person-token",
      arguments: { property_id: "p-7", description: "Roof leak" },
    });
  });

  it("tells the model the session is missing, instead of calling, when no token was handed over", async () => {
    const t = await setup();
    const runId = await t.open();
    await t.run(runId);
    await t.approve(runId);
    expect(await t.run(runId)).toEqual({ kind: "completed" });
    expect(t.invoked).toHaveLength(0);
    const run = await t.persistence.withTenant(TENANT_A, (r) => r.runs.get(runId));
    if (run === undefined) throw new Error("the run is missing");
    const items = await t.persistence.withTenant(TENANT_A, (r) => r.items.list(run.conversationId));
    expect(items.find((i) => i.type === "tool_result")).toMatchObject({
      outcome: { kind: "error", error: { code: "skill.error.auth_required" } },
    });
  });
});
