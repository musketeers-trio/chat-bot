import { PGlite } from "@electric-sql/pglite";
import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm";
import { runMigrations } from "@chatbot/adapters-persistence";
import type { RunEngineDeps } from "@chatbot/application";
import {
  DEFAULT_RUN_LIMITS,
  asInstant,
  asItemId,
  canonicalJson,
  type RunConfiguration,
  type ToolDefinition,
} from "@chatbot/domain";
import type { LlmProvider, LlmStreamPart, RunJob, RunJobHandler } from "@chatbot/ports";
import {
  BOT_VERSION,
  FakeClock,
  FakeDigest,
  FakeSkillExecutor,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  RUN_1,
  SequentialIdGenerator,
  TENANT_A,
  TENANT_B,
  sampleConversation,
  sampleRun,
  sampleUserItem,
  uuidFor,
  type SkillHandler,
} from "@chatbot/ports/testing";
import { describe, expect, it, vi } from "vitest";

import { createStrandsRunProcessor } from "./strands-run-processor";

const JOB: RunJob = { tenantId: TENANT_A, runId: RUN_1 };
const ATTEMPT = { attempt: 1, maxAttempts: 3, isLastAttempt: false } as const;

async function world(
  options: {
    llm?: LlmProvider;
    tools?: readonly ToolDefinition[];
    tenants?: readonly string[];
    cancelPollMs?: number;
    handlers?: Readonly<Record<string, SkillHandler>>;
  } = {},
) {
  // The real migrations, on real PostgreSQL (PGlite): this also proves 0013 applies.
  const db = new PGlite();
  const pool = {
    query: async (text: string, params?: readonly unknown[]) => {
      const out = await db.query(text, params as unknown[] | undefined);
      return { rows: out.rows as never[] };
    },
    exec: async (text: string) => {
      await db.exec(text);
    },
    transaction: <T>(fn: (c: never) => Promise<T>) =>
      db.transaction((tx) =>
        fn({
          query: async (text: string, params?: readonly unknown[]) => {
            const out = await tx.query(text, params as unknown[] | undefined);
            return { rows: out.rows as never[] };
          },
          exec: async (text: string) => {
            await tx.exec(text);
          },
        } as never),
      ),
  };
  await runMigrations(pool as never);

  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const configurations = new InMemoryRunConfigurationSource();
  const configuration: RunConfiguration = {
    botVersionId: BOT_VERSION,
    systemPrompt: "You are a test bot.",
    model: "fake-model",
    tools: options.tools ?? [],
  };
  configurations.set(configuration);
  await persistence.withTenant(TENANT_A, async (r) => {
    await r.conversations.create(sampleConversation());
    await r.items.append([sampleUserItem("1", "hola")]);
    await r.runs.create(sampleRun());
  });

  const llm = options.llm ?? new FakeLlmProvider(scripts.plainAnswer("Hola, soy el bot"));
  const skills = new FakeSkillExecutor(options.handlers ?? {});
  const engine: RunEngineDeps = {
    persistence,
    llm,
    skills,
    digest: new FakeDigest(),
    events,
    configurations,
    clock: new FakeClock(),
    ids: new SequentialIdGenerator("id"),
    tracer: new RecordingTracer(),
    meter: new RecordingMeter(),
    logger: new RecordingLogger(),
    limits: DEFAULT_RUN_LIMITS,
  };
  const legacy = vi.fn<RunJobHandler>(() => Promise.resolve());
  const handle = createStrandsRunProcessor({
    engine,
    pool: pool,
    legacy,
    tenants: new Set(options.tenants ?? []),
    ...(options.cancelPollMs === undefined ? {} : { cancelPollMs: options.cancelPollMs }),
  });
  const run = () => persistence.withTenant(TENANT_A, (r) => r.runs.get(RUN_1));
  const items = () =>
    persistence.withTenant(TENANT_A, (r) => r.items.list(sampleConversation().id));
  const steps = () => persistence.withTenant(TENANT_A, (r) => r.steps.list(RUN_1));
  const eventTypes = async () =>
    (await events.read({ tenantId: TENANT_A, runId: RUN_1 })).map((e) => e.type);
  const events_ = () => events.read({ tenantId: TENANT_A, runId: RUN_1 });
  return { handle, legacy, run, items, steps, eventTypes, persistence, skills, events: events_ };
}

describe("running a message with the Strands engine", () => {
  it("completes the run and leaves the same trail the durable engine leaves", async () => {
    const w = await world();

    await w.handle(JOB, ATTEMPT);

    expect((await w.run())?.status).toBe("completed");
    const answer = (await w.items()).find((i) => i.type === "assistant_message");
    expect(answer?.type === "assistant_message" && answer.parts).toEqual([
      { type: "text", text: "Hola, soy el bot" },
    ]);
    const steps = await w.steps();
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ index: 0, status: "completed", text: "Hola, soy el bot" });
    expect(steps[0]?.usage.outputTokens).toBeGreaterThan(0);
    const types = await w.eventTypes();
    for (const expected of [
      "run.created",
      "run.step.started",
      "message.delta",
      "usage",
      "run.completed",
      "done",
    ]) {
      expect(types).toContain(expected);
    }
    expect(types.filter((t) => t === "done")).toHaveLength(1);
    expect(w.legacy).not.toHaveBeenCalled();
  });

  it("fails the run with the provider's code when the company's key is rejected", async () => {
    const w = await world({
      llm: new FakeLlmProvider(
        scripts.providerError({ code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" }),
      ),
    });

    await w.handle(JOB, ATTEMPT);

    const run = await w.run();
    expect(run?.status).toBe("failed");
    expect(run?.error?.code).toBe("LLM_KEY_INVALID");
    expect(await w.eventTypes()).toContain("run.failed");
  });

  it("stops when the person asks to cancel, without waiting for the model", async () => {
    const slow: LlmProvider = {
      id: "slow",
      capabilities: () => ({
        contextWindowTokens: 8000,
        maxOutputTokens: 1000,
        parallelToolCalls: false,
      }),
      stream: () =>
        (async function* (): AsyncGenerator<LlmStreamPart> {
          await new Promise((r) => setTimeout(r, 1500));
          yield { type: "text_delta", text: "tarde" };
        })(),
    };
    const w = await world({ llm: slow, cancelPollMs: 40 });

    const running = w.handle(JOB, ATTEMPT);
    await new Promise((r) => setTimeout(r, 150));
    await w.persistence.withTenant(TENANT_A, (r) => r.runs.requestCancel(RUN_1));
    await running;

    expect((await w.run())?.status).toBe("cancelled");
    expect(await w.eventTypes()).toContain("run.cancelled");
  });

  it("keeps the conversation: a second message reaches the model with the first one", async () => {
    const requests: number[] = [];
    const counting: LlmProvider = {
      id: "counting",
      capabilities: () => ({
        contextWindowTokens: 8000,
        maxOutputTokens: 1000,
        parallelToolCalls: false,
      }),
      stream: (request) =>
        (async function* (): AsyncGenerator<LlmStreamPart> {
          await Promise.resolve();
          requests.push(request.messages.length);
          yield { type: "text_delta", text: "ok" };
          yield {
            type: "finish",
            reason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        })(),
    };
    const w = await world({ llm: counting });
    await w.handle(JOB, ATTEMPT);

    // The second message of the same conversation, as the API would create it.
    await w.persistence.withTenant(TENANT_A, async (r) => {
      await r.items.append([sampleUserItem("2", "segunda")]);
      await r.runs.create(
        sampleRun({
          id: "22222222-2222-4222-8222-222222222222" as never,
          triggerItemId: sampleUserItem("2").id,
        }),
      );
    });
    await w.handle(
      { tenantId: TENANT_A, runId: "22222222-2222-4222-8222-222222222222" as never },
      ATTEMPT,
    );

    expect(requests).toEqual([1, 3]);
  });
});

describe("what the Strands engine leaves to the durable one", () => {
  it("delegates a tenant that is not on the list", async () => {
    const w = await world({ tenants: [TENANT_B] });

    await w.handle(JOB, ATTEMPT);

    expect(w.legacy).toHaveBeenCalledTimes(1);
    expect((await w.run())?.status).toBe("queued");
  });

  it("delegates a run that already finished, so its closing events are repaired as before", async () => {
    const w = await world();
    await w.handle(JOB, ATTEMPT);

    await w.handle(JOB, { ...ATTEMPT, attempt: 2 });

    expect(w.legacy).toHaveBeenCalledTimes(1);
  });
});

const APPROVAL_TOOL: ToolDefinition = {
  name: "crm__create",
  description: "Creates a record",
  inputSchema: { type: "object" },
  requiresApproval: true,
};
const asksToCreate = () =>
  new FakeLlmProvider(scripts.requiresApproval("crm__create", { name: "X" }, "Creado"));
const created = { crm__create: () => ({ ok: true as const, data: { id: 1 } }) };
const resumeJob: RunJob = { ...JOB, resumeKey: "decision-1" };

async function pausedWorld() {
  const w = await world({ llm: asksToCreate(), tools: [APPROVAL_TOOL], handlers: created });
  await w.handle(JOB, ATTEMPT);
  const approvals = await w.persistence.withTenant(TENANT_A, (r) => r.approvals.listByRun(RUN_1));
  return { w, approvals };
}

/** What the API does when the person decides: record it and put the run back to work. */
const decide = (
  w: Awaited<ReturnType<typeof world>>,
  callId: string,
  status: "approved" | "rejected",
) =>
  w.persistence.withTenant(TENANT_A, async (r) => {
    await r.approvals.decide(RUN_1, callId as never, {
      status,
      decidedAt: asInstant(5),
      decidedBy: "user:1",
    });
    await r.runs.transition(RUN_1, "requires_action", "resume", { startedAt: asInstant(5) });
  });

describe("a call that needs the person's approval, with the Strands engine", () => {
  it("pauses before the effect and stores the approval exactly as the API expects it", async () => {
    const { w, approvals } = await pausedWorld();

    expect((await w.run())?.status).toBe("requires_action");
    expect(w.skills.effects).toHaveLength(0);
    const expectedHash = new FakeDigest().sha256Hex(
      canonicalJson({ arguments: { name: "X" }, skill: "crm__create" }),
    );
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      skill: "crm__create",
      status: "pending",
      inputHash: expectedHash,
    });
    const announced = (await w.events()).find((e) => e.type === "run.requires_action");
    expect(announced).toMatchObject({
      skill: "crm__create",
      arguments: { name: "X" },
      inputHash: expectedHash,
    });
    expect(await w.eventTypes()).not.toContain("done");
    expect(w.legacy).not.toHaveBeenCalled();
  });

  it("goes on in a fresh worker once the person approves, and the effect happens once", async () => {
    const { w, approvals } = await pausedWorld();
    await decide(w, approvals[0]?.callId ?? "", "approved");

    await w.handle(resumeJob, ATTEMPT);

    expect((await w.run())?.status).toBe("completed");
    expect(w.skills.effects).toHaveLength(1);
    const items = await w.items();
    expect(items.find((i) => i.type === "tool_result")).toMatchObject({
      outcome: { kind: "data" },
    });
    expect(items.find((i) => i.type === "assistant_message")).toMatchObject({
      parts: [{ type: "text", text: "Creado" }],
    });
    const steps = await w.steps();
    expect(steps.map((s) => [s.index, s.status])).toEqual([
      [0, "completed"],
      [1, "completed"],
    ]);
    const types = await w.eventTypes();
    expect(types.filter((t) => t === "done")).toHaveLength(1);
    expect(types.filter((t) => t === "tool_call.ready")).toHaveLength(1);
  });

  it("runs nothing when the person says no, and the model is told", async () => {
    const { w, approvals } = await pausedWorld();
    await decide(w, approvals[0]?.callId ?? "", "rejected");

    await w.handle(resumeJob, ATTEMPT);

    expect((await w.run())?.status).toBe("completed");
    expect(w.skills.effects).toHaveLength(0);
    const result = (await w.items()).find((i) => i.type === "tool_result");
    expect(result).toMatchObject({
      outcome: { kind: "error", error: { code: "skill.error.rejected" } },
    });
  });

  it("hands over a run the durable engine paused: that session is not here", async () => {
    const w = await world({ llm: asksToCreate(), tools: [APPROVAL_TOOL], handlers: created });
    await w.persistence.withTenant(TENANT_A, async (r) => {
      await r.runs.transition(RUN_1, "queued", "take", { startedAt: asInstant(2) });
      await r.approvals.createIfAbsent({
        tenantId: TENANT_A,
        runId: RUN_1,
        callId: "call-0-0" as never,
        skill: "crm__create",
        inputHash: "abc",
        status: "approved",
        createdAt: asInstant(3),
      });
    });

    await w.handle(resumeJob, ATTEMPT);

    expect(w.legacy).toHaveBeenCalledTimes(1);
    expect(w.skills.effects).toHaveLength(0);
  });
});

describe("the conversation the model sees stays in step with the items (the truth)", () => {
  it("shows the model what a person wrote while they had the conversation", async () => {
    const asked: string[][] = [];
    const spy: LlmProvider = {
      id: "spy",
      capabilities: () => ({
        contextWindowTokens: 8000,
        maxOutputTokens: 1000,
        parallelToolCalls: false,
      }),
      stream: (request) =>
        (async function* (): AsyncGenerator<LlmStreamPart> {
          await Promise.resolve();
          asked.push(request.messages.map((m) => (m.role === "tool" ? m.content : m.text)));
          yield { type: "text_delta", text: "ok" };
          yield {
            type: "finish",
            reason: "stop",
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        })(),
    };
    const w = await world({ llm: spy });
    await w.handle(JOB, ATTEMPT);

    // Meanwhile a person answered from the company's desk, and then the user wrote again.
    const second = "22222222-2222-4222-8222-222222222222";
    await w.persistence.withTenant(TENANT_A, async (r) => {
      await r.items.append([
        {
          id: asItemId(uuidFor("human-1")),
          tenantId: TENANT_A,
          conversationId: sampleConversation().id,
          key: "human-1",
          createdAt: asInstant(2),
          type: "assistant_message",
          parts: [{ type: "text", text: "Soy Ana, una persona del equipo" }],
        },
        sampleUserItem("2", "segunda"),
      ]);
      await r.runs.create(
        sampleRun({ id: second as never, triggerItemId: sampleUserItem("2").id }),
      );
    });
    await w.handle({ tenantId: TENANT_A, runId: second as never }, ATTEMPT);

    const lastRequest = asked.at(-1)?.join(" | ") ?? "";
    expect(lastRequest).toContain("Soy Ana, una persona del equipo");
    expect(lastRequest).toContain("segunda");
    expect(lastRequest.indexOf("Soy Ana")).toBeLessThan(lastRequest.indexOf("segunda"));
  });
});
