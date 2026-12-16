import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import {
  asCallId,
  asRunId,
  asTenantId,
  canonicalJson,
  domainError,
  type RunId,
} from "@chatbot/domain";
import type { LlmProvider, LlmRequest, LlmStreamPart } from "@chatbot/ports";
import { FakeDigest } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { createWorld, tool } from "../testing/world.testkit";

const ok = (data: number) => () => ({ ok: true as const, data });

const threeTools = () =>
  scripts.chainedTools(
    [
      { name: "crm__lookup", arguments: { id: 1 } },
      { name: "crm__orders", arguments: { id: 1 } },
      { name: "crm__notes", arguments: { id: 1 } },
    ],
    "Here is everything.",
  );
const crmTools = [tool("crm__lookup"), tool("crm__orders"), tool("crm__notes")];
const crmSkills = { crm__lookup: ok(1), crm__orders: ok(2), crm__notes: ok(3) };

describe("executeRun: plain answer", () => {
  it("completes the run with the full canonical event list in order", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hello world") });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "hi");

    expect(await w.execute(runId)).toEqual({ kind: "completed" });

    const run = await w.run(runId);
    expect(run?.status).toBe("completed");
    expect(run?.startedAt).toBeDefined();
    expect(run?.finishedAt).toBeDefined();
    const events = await w.eventsOf(runId);
    expect(events.map((e) => e.type)).toEqual([
      "run.created",
      "run.step.started",
      "message.delta",
      "message.delta",
      "run.step.completed",
      "usage",
      "run.completed",
      "done",
    ]);
    expect(events.map((e) => e.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const items = await w.items(conversation);
    expect(items.map((i) => i.type)).toEqual(["user_message", "assistant_message"]);
    expect(items[1]).toMatchObject({ parts: [{ type: "text", text: "hello world" }] });
    expect((await w.steps(runId)).map((s) => s.status)).toEqual(["completed"]);
  });

  it("sends the system prompt, the history and the pinned model to the provider", async () => {
    const seen: LlmRequest[] = [];
    const w = createWorld({
      script: scripts.plainAnswer("ok"),
      systemPrompt: "Be brief.",
      wrapLlm: (inner): LlmProvider => ({
        id: "spy",
        capabilities: (m) => inner.capabilities(m),
        stream: (request): AsyncIterable<LlmStreamPart> => {
          seen.push(request);
          return inner.stream(request);
        },
      }),
    });
    const runId = await w.send(await w.conversation(), "hi");
    await w.execute(runId);
    expect(seen[0]).toMatchObject({
      model: "fake-model",
      messages: [{ role: "user", text: "hi" }],
    });
    expect(seen[0]?.system.startsWith("Be brief.")).toBe(true);
  });

  it("always adds the platform rule about missing skills and denied access after the bot's own prompt", async () => {
    const run = async (systemPrompt: string) => {
      const seen: LlmRequest[] = [];
      const w = createWorld({
        script: scripts.plainAnswer("ok"),
        systemPrompt,
        wrapLlm: (inner): LlmProvider => ({
          id: "spy",
          capabilities: (m) => inner.capabilities(m),
          stream: (request): AsyncIterable<LlmStreamPart> => {
            seen.push(request);
            return inner.stream(request);
          },
        }),
      });
      await w.execute(await w.send(await w.conversation(), "hi"));
      return seen[0]?.system ?? "";
    };
    for (const prompt of ["Be brief.", ""]) {
      const system = await run(prompt);
      expect(system.startsWith(prompt)).toBe(true);
      expect(system).toContain("none of your tools");
      expect(system).toContain("permission");
      expect(system).toContain("tell the person");
    }
  });

  it("returns not_found for an unknown run and does not throw", async () => {
    const w = createWorld({ script: scripts.plainAnswer("x") });
    expect(await w.execute(asRunId("nope"))).toEqual({ kind: "not_found" });
    expect(await w.deps.persistence.withTenant(asTenantId("other"), () => Promise.resolve(1))).toBe(
      1,
    );
  });

  it("fails the run with INTERNAL_ERROR when the pinned bot version cannot be loaded", async () => {
    const w = createWorld({ script: scripts.plainAnswer("x") });
    const runId = await w.send(await w.conversation(), "hi");
    const broken = { ...w.deps, configurations: { load: () => Promise.resolve(undefined) } };
    expect(await w.execute(runId, broken)).toEqual({ kind: "failed" });
    const run = await w.run(runId);
    expect(run?.error).toMatchObject({ code: "INTERNAL_ERROR", fault: "platform" });
    expect((await w.eventsOf(runId)).map((e) => e.type)).toEqual([
      "run.created",
      "error",
      "run.failed",
      "done",
    ]);
  });
});

describe("executeRun: tools", () => {
  it("runs one tool and gives its result back to the model", async () => {
    const w = createWorld({
      script: scripts.oneTool("crm__lookup", { id: 7 }, "Found it."),
      tools: [tool("crm__lookup")],
      skills: { crm__lookup: ok(42) },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "look up 7");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });

    const items = await w.items(conversation);
    expect(items.map((i) => i.type)).toEqual([
      "user_message",
      "tool_call",
      "tool_result",
      "assistant_message",
    ]);
    expect(items[2]).toMatchObject({ outcome: { kind: "data", data: 42 } });
    expect(w.skills.effects).toHaveLength(1);
    expect(w.skills.effects[0]).toMatchObject({
      skill: "crm__lookup",
      arguments: { id: 7 },
      idempotencyKey: `${runId}:0:call-1-1`,
    });
    const types = (await w.eventsOf(runId)).map((e) => e.type);
    expect(types).toContain("tool_call.delta");
    expect(types).toContain("tool_call.ready");
    expect(types).toContain("tool.result");
  });

  it("completes a run with 3 simulated tool calls through all its states", async () => {
    const w = createWorld({ script: threeTools(), tools: crmTools, skills: crmSkills });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "everything about 1");
    expect((await w.run(runId))?.status).toBe("queued");

    expect(await w.execute(runId)).toEqual({ kind: "completed" });

    expect((await w.run(runId))?.status).toBe("completed");
    expect(w.skills.effects.map((c) => c.skill)).toEqual([
      "crm__lookup",
      "crm__orders",
      "crm__notes",
    ]);
    const events = await w.eventsOf(runId);
    expect(events.filter((e) => e.type === "tool.result")).toHaveLength(3);
    expect(events.filter((e) => e.type === "run.step.started")).toHaveLength(4);
    expect(events.filter((e) => e.type === "run.step.completed")).toHaveLength(4);
    expect(events.at(-2)?.type).toBe("run.completed");
    expect(events.at(-1)?.type).toBe("done");
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
  });

  it("hands a failing skill's error to the model as data and finishes the run", async () => {
    const w = createWorld({
      script: scripts.toolThenRecover("crm__lookup", {}, "Sorry, the CRM is down."),
      tools: [tool("crm__lookup")],
      skills: {
        crm__lookup: () => ({
          ok: false as const,
          error: { code: "skill.error.timeout", message: "no answer in 10s" },
        }),
      },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "lookup");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    const items = await w.items(conversation);
    expect(items[2]).toMatchObject({
      type: "tool_result",
      outcome: { kind: "error", error: { code: "skill.error.timeout" } },
    });
    const errorEvent = (await w.eventsOf(runId)).find((e) => e.type === "tool.error");
    expect(errorEvent).toMatchObject({ error: { code: "skill.error.timeout" } });
  });

  it("returns skill.error.not_allowed for a tool outside the bot's allowlist and does not execute it", async () => {
    const w = createWorld({
      script: scripts.oneTool("secret__admin", {}, "done"),
      tools: [tool("crm__lookup")],
      skills: { secret__admin: ok(1) },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "hack");
    await w.execute(runId);
    expect(w.skills.invocations).toBe(0);
    const result = (await w.items(conversation))[2];
    expect(result).toMatchObject({
      outcome: { kind: "error", error: { code: "skill.error.not_allowed" } },
    });
    expect(JSON.stringify(result)).toContain("not available");
  });

  it("stops executing a tool after its error cap and tells the model, without crashing the run", async () => {
    const w = createWorld({
      script: scripts.stepLimit("crm__lookup"),
      tools: [tool("crm__lookup")],
      skills: {
        crm__lookup: () => ({
          ok: false as const,
          error: { code: "skill.error.http", message: "500" },
        }),
      },
      limits: { maxSteps: 6 },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "loop");
    await w.execute(runId);
    expect(w.skills.invocations).toBe(3);
    const results = (await w.items(conversation)).filter((i) => i.type === "tool_result");
    expect(results).toHaveLength(6);
    expect(results[3]).toMatchObject({
      outcome: { error: { code: "skill.error.retry_cap_exceeded" } },
    });
  });

  it("fails with RUN_LIMIT_EXCEEDED (max_steps) after 10 steps and executes exactly 10 tools", async () => {
    const w = createWorld({
      script: scripts.stepLimit("loop__again"),
      tools: [tool("loop__again")],
      skills: { loop__again: ok(1) },
    });
    const runId = await w.send(await w.conversation(), "loop");
    expect(await w.execute(runId)).toEqual({ kind: "failed" });
    const run = await w.run(runId);
    expect(run?.status).toBe("failed");
    expect(run?.error).toMatchObject({
      code: "RUN_LIMIT_EXCEEDED",
      details: { limit: "max_steps" },
    });
    expect(w.skills.effects).toHaveLength(10);
    const types = (await w.eventsOf(runId)).map((e) => e.type);
    expect(types.slice(-3)).toEqual(["error", "run.failed", "done"]);
  });

  it("pauses in requires_action for a tool that needs approval, without executing it", async () => {
    const w = createWorld({
      script: scripts.requiresApproval("pay__refund", { amount: 5 }, "Refunded."),
      tools: [tool("pay__refund", { requiresApproval: true })],
      skills: { pay__refund: ok(1) },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "refund me");
    expect(await w.execute(runId)).toEqual({ kind: "requires_action" });
    expect((await w.run(runId))?.status).toBe("requires_action");
    expect(w.skills.invocations).toBe(0);
    const events = await w.eventsOf(runId);
    expect(events.at(-1)).toMatchObject({
      type: "run.requires_action",
      callId: "call-1-1",
      skill: "pay__refund",
    });
    expect(events.some((e) => e.type === "done")).toBe(false);
    expect((await w.items(conversation)).map((i) => i.type)).toEqual(["user_message", "tool_call"]);
    // A second delivery of the job neither re-executes nor emits again.
    expect(await w.execute(runId)).toEqual({ kind: "waiting" });
    expect(await w.eventsOf(runId)).toEqual(events);
  });
});

describe("executeRun: provider failure and limits", () => {
  it("keeps what the provider said (details) on the failed run, so the company can read it", async () => {
    const w = createWorld({
      script: scripts.providerError({
        code: "LLM_NOT_CONFIGURED",
        message: "The provider does not offer the model to this key",
        fault: "tenant",
        details: {
          provider: "google",
          provider_status: 404,
          provider_message: "no longer available",
        },
      }),
    });
    const runId = await w.send(await w.conversation(), "hi");
    await w.execute(runId);
    expect((await w.run(runId))?.error).toMatchObject({
      code: "LLM_NOT_CONFIGURED",
      details: {
        provider: "google",
        provider_status: 404,
        provider_message: "no longer available",
      },
    });
  });

  it("fails with the provider's tenant-fault code and emits error, run.failed, done", async () => {
    const w = createWorld({
      script: scripts.providerError({
        code: "LLM_KEY_INVALID",
        message: "bad key",
        fault: "tenant",
      }),
    });
    const runId = await w.send(await w.conversation(), "hi");
    expect(await w.execute(runId)).toEqual({ kind: "failed" });
    expect((await w.run(runId))?.error).toMatchObject({ code: "LLM_KEY_INVALID", fault: "tenant" });
    expect((await w.eventsOf(runId)).slice(-3).map((e) => e.type)).toEqual([
      "error",
      "run.failed",
      "done",
    ]);
  });

  it("fails with limit=timeout when the deadline passes during a tool call", async () => {
    const w = createWorld({
      script: scripts.chainedTools(
        [
          { name: "slow__one", arguments: {} },
          { name: "slow__two", arguments: {} },
        ],
        "done",
      ),
      tools: [tool("slow__one"), tool("slow__two")],
      skills: {
        slow__one: () => {
          w.clock.advance(120_000);
          return { ok: true as const, data: 1 };
        },
        slow__two: ok(2),
      },
    });
    const runId = await w.send(await w.conversation(), "go");
    expect(await w.execute(runId)).toEqual({ kind: "failed" });
    expect((await w.run(runId))?.error).toMatchObject({
      code: "RUN_LIMIT_EXCEEDED",
      details: { limit: "timeout" },
    });
    expect(w.skills.invocations).toBe(1);
  });

  it("fails with limit=token_budget once the run has spent its budget", async () => {
    const w = createWorld({
      script: scripts.stepLimit("loop__again"),
      tools: [tool("loop__again")],
      skills: { loop__again: ok(1) },
      limits: { tokenBudget: 50 },
    });
    const runId = await w.send(await w.conversation(), "go");
    await w.execute(runId);
    expect((await w.run(runId))?.error).toMatchObject({ details: { limit: "token_budget" } });
  });

  it("a bot cannot raise a limit above the global ceiling", async () => {
    const w = createWorld({
      script: scripts.stepLimit("loop__again"),
      tools: [tool("loop__again")],
      skills: { loop__again: ok(1) },
      limits: { maxSteps: 50 },
      ceiling: { maxSteps: 3, timeoutMs: 120_000, maxToolErrorsPerTool: 3, maxToolErrorsPerRun: 6 },
    });
    const runId = await w.send(await w.conversation(), "go");
    await w.execute(runId);
    expect(w.skills.effects).toHaveLength(3);
  });
});

describe("executeRun: crash recovery (persist, then act)", () => {
  it("resumes at step 3 after the worker is killed after step 2, repeating no effect and no model call", async () => {
    const w = createWorld({ script: threeTools(), tools: crmTools, skills: crmSkills });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "everything");
    // Step 2 (index 1): the tool effect lands, then the worker dies before storing the result.
    w.skills.crashAfterEffectOnce(`${runId}:1:call-2-1`);

    await expect(w.execute(runId)).rejects.toThrow("simulated worker crash");
    expect((await w.run(runId))?.status).toBe("in_progress");
    expect(w.llmCalls).toBe(2);

    const restarted = w.newWorker();
    expect(await w.execute(runId, restarted)).toEqual({ kind: "completed" });

    expect(w.skills.effects.map((c) => c.idempotencyKey)).toEqual([
      `${runId}:0:call-1-1`,
      `${runId}:1:call-2-1`,
      `${runId}:2:call-3-1`,
    ]);
    // Steps 1 and 2 were persisted, so the restart calls the model only for step 3 and the answer.
    expect(w.llmCalls).toBe(4);
    const items = await w.items(conversation);
    expect(items.map((i) => i.type)).toEqual([
      "user_message",
      "tool_call",
      "tool_result",
      "tool_call",
      "tool_result",
      "tool_call",
      "tool_result",
      "assistant_message",
    ]);
    const events = await w.eventsOf(runId);
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
    expect(events.filter((e) => e.type === "tool.result")).toHaveLength(3);
    expect(events.filter((e) => e.type === "run.created")).toHaveLength(1);
    expect(events.filter((e) => e.type === "done")).toHaveLength(1);
  });

  it("does not call a skill again when its result was already stored", async () => {
    const w = createWorld({ script: threeTools(), tools: crmTools, skills: crmSkills });
    const runId = await w.send(await w.conversation(), "go");
    w.skills.crashAfterEffectOnce(`${runId}:2:call-3-1`);
    await expect(w.execute(runId)).rejects.toThrow("simulated worker crash");
    const before = w.skills.invocations;
    await w.execute(runId, w.newWorker());
    expect(w.skills.invocations).toBe(before + 1);
    expect(w.skills.effects).toHaveLength(3);
  });

  it("makes a second delivery of a finished run a no-op", async () => {
    const w = createWorld({ script: threeTools(), tools: crmTools, skills: crmSkills });
    const runId = await w.send(await w.conversation(), "go");
    await w.execute(runId);
    const events = await w.eventsOf(runId);
    const calls = w.llmCalls;
    expect(await w.execute(runId, w.newWorker())).toEqual({
      kind: "already_terminal",
      status: "completed",
    });
    expect(w.llmCalls).toBe(calls);
    expect(w.skills.invocations).toBe(3);
    expect(await w.eventsOf(runId)).toEqual(events);
  });

  it("repairs terminal events lost after the status change, without duplicating any", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation(), "hi");
    await w.execute(runId);
    const all = await w.eventsOf(runId);
    // Simulate Redis losing the tail: a fresh bus that only has the early events.
    const lossy = w.newWorker();
    const partial = new (w.events.constructor as new () => typeof w.events)();
    for (const event of all.slice(0, 3)) {
      await partial.publish({ tenantId: w.tenantId, runId }, event, `seed:${String(event.id)}`);
    }
    await w.execute(runId, { ...lossy, events: partial });
    const types = (await partial.read({ tenantId: w.tenantId, runId })).map((e) => e.type);
    expect(types.slice(-3)).toEqual(["usage", "run.completed", "done"]);
  });
});

describe("executeRun: cancel", () => {
  it("stops between tool calls once cancel is requested and emits run.cancelled then done", async () => {
    const w = createWorld({
      script: scripts.parallelTools(
        [
          { name: "a__one", arguments: {} },
          { name: "a__two", arguments: {} },
        ],
        "done",
      ),
      tools: [tool("a__one"), tool("a__two")],
      skills: {
        a__one: async () => {
          await w.cancel(runIdRef.value);
          return { ok: true as const, data: 1 };
        },
        a__two: ok(2),
      },
    });
    const runIdRef = { value: asRunId("unset") };
    runIdRef.value = await w.send(await w.conversation(), "go");
    expect(await w.execute(runIdRef.value)).toEqual({ kind: "cancelled" });
    expect((await w.run(runIdRef.value))?.status).toBe("cancelled");
    expect(w.skills.invocations).toBe(1);
    expect((await w.eventsOf(runIdRef.value)).slice(-2).map((e) => e.type)).toEqual([
      "run.cancelled",
      "done",
    ]);
  });

  it("persists the partial message when cancel arrives mid-stream", async () => {
    const runIdRef = { value: asRunId("unset") };
    const holder: { world?: ReturnType<typeof createWorld> } = {};
    const w = createWorld({
      script: scripts.plainAnswer("one two three four"),
      wrapLlm: (inner): LlmProvider => ({
        id: "cancelling",
        capabilities: (m) => inner.capabilities(m),
        async *stream(request) {
          let deltas = 0;
          for await (const part of inner.stream(request)) {
            yield part;
            if (part.type === "text_delta") {
              deltas += 1;
              if (deltas === 2) await holder.world?.cancel(runIdRef.value);
            }
          }
        },
      }),
    });
    holder.world = w;
    const conversation = await w.conversation();
    runIdRef.value = await w.send(conversation, "go");
    expect(await w.execute(runIdRef.value)).toEqual({ kind: "cancelled" });
    const items = await w.items(conversation);
    expect(items.at(-1)).toMatchObject({
      type: "assistant_message",
      parts: [{ type: "text", text: "one two " }],
    });
  });
});

describe("executeRun: context window", () => {
  it("prunes the oldest turns, records a compaction and still answers", async () => {
    const w = createWorld({ script: scripts.plainAnswer("ok"), contextWindowTokens: 700 });
    const conversation = await w.conversation();
    for (let i = 0; i < 4; i += 1) {
      const id = await w.send(conversation, `question ${String(i)} ${"filler ".repeat(120)}`);
      await w.execute(id);
    }
    const items = await w.items(conversation);
    expect(items.some((i) => i.type === "system_event" && i.event === "compaction")).toBe(true);
    expect(items.filter((i) => i.type === "assistant_message")).toHaveLength(4);
  });

  it("fails with RUN_LIMIT_EXCEEDED (token_budget) when even the current turn cannot fit", async () => {
    const w = createWorld({ script: scripts.plainAnswer("ok"), contextWindowTokens: 400 });
    const runId = await w.send(await w.conversation(), "x".repeat(4_000));
    expect(await w.execute(runId)).toEqual({ kind: "failed" });
    expect((await w.run(runId))?.error).toMatchObject({
      code: "RUN_LIMIT_EXCEEDED",
      details: { limit: "token_budget" },
    });
    expect(w.llmCalls).toBe(0);
  });
});

describe("executeRun: observability", () => {
  it("produces one trace with invoke_agent, chat and execute_tool spans, parented under the run", async () => {
    const w = createWorld({ script: threeTools(), tools: crmTools, skills: crmSkills });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "go");
    await w.execute(runId);
    const spans = w.tracer.spans;
    expect(new Set(spans.map((s) => s.kind))).toEqual(
      new Set(["invoke_agent", "chat", "execute_tool"]),
    );
    expect(new Set(spans.map((s) => s.traceId)).size).toBe(1);
    expect(w.tracer.ofKind("invoke_agent")).toHaveLength(1);
    expect(w.tracer.ofKind("chat")).toHaveLength(4);
    expect(w.tracer.ofKind("execute_tool")).toHaveLength(3);
    for (const s of [...w.tracer.ofKind("chat"), ...w.tracer.ofKind("execute_tool")]) {
      expect(s.parentKind).toBe("invoke_agent");
    }
    expect(spans.every((s) => s.status === "ok")).toBe(true);
    // The real conversation id, never an invented one.
    expect(w.tracer.ofKind("invoke_agent")[0]?.attributes).toMatchObject({
      tenantId: w.tenantId,
      conversationId: conversation.id,
      runId,
    });
    expect(w.tracer.ofKind("execute_tool")[0]?.attributes).toMatchObject({
      toolName: "crm__lookup",
    });
  });

  it("marks the span of a failed run as error and records the outcome metric", async () => {
    const w = createWorld({
      script: scripts.providerError({
        code: "LLM_PROVIDER_UNAVAILABLE",
        message: "5xx",
        fault: "platform",
      }),
    });
    const runId = await w.send(await w.conversation(), "hi");
    await w.execute(runId);
    expect(w.tracer.ofKind("invoke_agent")[0]?.status).toBe("error");
    expect(w.meter.events).toContainEqual({
      type: "run.outcome",
      tenantId: w.tenantId,
      outcome: "failed",
    });
  });

  it("logs ids and counters but never message text or tool arguments", async () => {
    const w = createWorld({
      script: scripts.oneTool("crm__lookup", { ssn: "123-45-6789" }, "answer-text-xyz"),
      tools: [tool("crm__lookup")],
      skills: { crm__lookup: ok(1) },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "my-secret-question");
    await w.execute(runId);
    const logged = JSON.stringify(w.logger.lines);
    expect(w.logger.lines.length).toBeGreaterThan(0);
    expect(logged).toContain(runId);
    expect(logged).toContain(conversation.id);
    for (const secret of ["my-secret-question", "123-45-6789", "answer-text-xyz"]) {
      expect(logged).not.toContain(secret);
    }
  });

  it("records token and latency metrics per step", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hello") });
    const runId = await w.send(await w.conversation(), "hi");
    await w.execute(runId);
    expect(w.meter.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(["tokens", "step.latency", "run.outcome"]),
    );
  });
});

describe("executeRun: provider chosen per run", () => {
  const spy = (id: string, inner: LlmProvider, seen: LlmRequest[]): LlmProvider => ({
    id,
    capabilities: (m) => inner.capabilities(m),
    stream: (request): AsyncIterable<LlmStreamPart> => {
      seen.push(request);
      return inner.stream(request);
    },
  });

  it("uses the provider and model the resolver picks, and leaves the default one unused", async () => {
    const platformSeen: LlmRequest[] = [];
    const companySeen: LlmRequest[] = [];
    const w = createWorld({
      script: scripts.plainAnswer("from the platform"),
      wrapLlm: (inner) => spy("platform", inner, platformSeen),
    });
    const company = spy(
      "company",
      new FakeLlmProvider(scripts.plainAnswer("from the company")),
      companySeen,
    );
    const runId = await w.send(await w.conversation(), "hi");
    const asked: string[] = [];
    const deps = {
      ...w.deps,
      resolveLlm: (run: { tenantId: string; conversationId: string }) => {
        asked.push(`${run.tenantId}/${run.conversationId}`);
        return Promise.resolve({
          ok: true as const,
          value: { llm: company, model: "company-model" },
        });
      },
    };
    expect(await w.execute(runId, deps)).toEqual({ kind: "completed" });
    expect(platformSeen).toHaveLength(0);
    expect(companySeen[0]).toMatchObject({ model: "company-model" });
    expect(asked).toHaveLength(1);
  });

  it("keeps the bot version's model when the resolver does not pick one", async () => {
    const seen: LlmRequest[] = [];
    const w = createWorld({ script: scripts.plainAnswer("ok") });
    const runId = await w.send(await w.conversation(), "hi");
    const deps = {
      ...w.deps,
      resolveLlm: () =>
        Promise.resolve({ ok: true as const, value: { llm: spy("c", w.deps.llm, seen) } }),
    };
    await w.execute(runId, deps);
    expect(seen[0]).toMatchObject({ model: "fake-model" });
  });

  it("fails the run with the resolver's error, without calling any model", async () => {
    const seen: LlmRequest[] = [];
    const w = createWorld({
      script: scripts.plainAnswer("never"),
      wrapLlm: (inner) => spy("platform", inner, seen),
    });
    const runId = await w.send(await w.conversation(), "hi");
    const deps = {
      ...w.deps,
      resolveLlm: () =>
        Promise.resolve({
          ok: false as const,
          error: domainError("LLM_NOT_CONFIGURED", "Connect your AI provider", "tenant"),
        }),
    };
    expect(await w.execute(runId, deps)).toEqual({ kind: "failed" });
    expect(seen).toHaveLength(0);
    const run = await w.run(runId);
    expect(run?.error).toMatchObject({ code: "LLM_NOT_CONFIGURED", fault: "tenant" });
    expect((await w.eventsOf(runId)).map((e) => e.type)).toEqual([
      "run.created",
      "error",
      "run.failed",
      "done",
    ]);
  });
});

describe("executeRun: tools resolved per run", () => {
  const spyTools = (inner: LlmProvider, seen: LlmRequest[]): LlmProvider => ({
    id: inner.id,
    capabilities: (m) => inner.capabilities(m),
    stream: (request): AsyncIterable<LlmStreamPart> => {
      seen.push(request);
      return inner.stream(request);
    },
  });

  it("offers the resolved tools to the model, sorted by name, and runs a call to one of them", async () => {
    const seen: LlmRequest[] = [];
    const w = createWorld({
      script: scripts.oneTool("zeta__go", { id: 1 }, "Done."),
      wrapLlm: (inner) => spyTools(inner, seen),
      skills: { zeta__go: ok(5) },
    });
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "go");
    const deps = {
      ...w.deps,
      resolveTools: () => Promise.resolve([tool("zeta__go"), tool("alpha__go")]),
    };
    expect(await w.execute(runId, deps)).toEqual({ kind: "completed" });
    expect(seen[0]?.tools.map((t) => t.name)).toEqual(["alpha__go", "zeta__go"]);
    expect(w.skills.effects.map((c) => c.skill)).toEqual(["zeta__go"]);
  });

  it("keeps the bot version's own tool when a resolved one has the same name", async () => {
    const seen: LlmRequest[] = [];
    const w = createWorld({
      script: scripts.plainAnswer("ok"),
      tools: [tool("crm__lookup", { description: "from the bot" })],
      wrapLlm: (inner) => spyTools(inner, seen),
    });
    const runId = await w.send(await w.conversation(), "hi");
    const deps = {
      ...w.deps,
      resolveTools: () =>
        Promise.resolve([
          tool("crm__lookup", { description: "from the company" }),
          tool("sos__other"),
        ]),
    };
    await w.execute(runId, deps);
    expect(seen[0]?.tools.map((t) => [t.name, t.description])).toEqual([
      ["crm__lookup", "from the bot"],
      ["sos__other", expect.any(String)],
    ]);
  });
});

describe("executeRun: confirmation before a tool runs", () => {
  const args = { amount: 5 };
  const world = () =>
    createWorld({
      script: scripts.requiresApproval("pay__refund", args, "Refunded."),
      tools: [tool("pay__refund", { requiresApproval: true })],
      skills: { pay__refund: ok(1) },
    });
  type W = ReturnType<typeof world>;
  const decide = (w: W, runId: RunId, status: "approved" | "rejected") =>
    w.persistence.withTenant(w.tenantId, async (r) => {
      await r.approvals.decide(runId, asCallId("call-1-1"), {
        status,
        decidedAt: w.clock.now(),
        decidedBy: "user:ana",
      });
      await r.runs.transition(runId, "requires_action", "resume");
    });
  const approvalsOf = (w: W, runId: RunId) =>
    w.persistence.withTenant(w.tenantId, (r) => r.approvals.listByRun(runId));

  it("stores a pending approval bound to the exact arguments, and tells the client what to confirm", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "refund me");
    expect(await w.execute(runId)).toEqual({ kind: "requires_action" });
    const [approval] = await approvalsOf(w, runId);
    expect(approval).toMatchObject({ skill: "pay__refund", status: "pending", callId: "call-1-1" });
    expect(approval?.inputHash).toBe(
      new FakeDigest().sha256Hex(canonicalJson({ arguments: args, skill: "pay__refund" })),
    );
    expect((await w.eventsOf(runId)).at(-1)).toMatchObject({
      type: "run.requires_action",
      skill: "pay__refund",
      arguments: args,
      inputHash: approval?.inputHash,
    });
    expect(w.skills.invocations).toBe(0);
  });

  it("runs the tool once the approval is approved, telling the executor it was confirmed", async () => {
    const w = world();
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "refund me");
    await w.execute(runId);
    await decide(w, runId, "approved");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(w.skills.effects).toHaveLength(1);
    expect(w.skills.effects[0]).toMatchObject({ skill: "pay__refund", approved: true });
    const results = (await w.items(conversation)).filter((i) => i.type === "tool_result");
    expect(results).toHaveLength(1);
    expect((await w.eventsOf(runId)).at(-1)).toMatchObject({ type: "done", status: "completed" });
  });

  it("hands a rejection to the model as data and never runs the tool", async () => {
    const w = world();
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "refund me");
    await w.execute(runId);
    await decide(w, runId, "rejected");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(w.skills.invocations).toBe(0);
    const result = (await w.items(conversation)).find((i) => i.type === "tool_result");
    expect(result).toMatchObject({
      outcome: { kind: "error", error: { code: "skill.error.rejected" } },
    });
  });

  it("tells the model a rejection is the person's choice, to accept and not offer again", async () => {
    const w = world();
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "refund me");
    await w.execute(runId);
    await decide(w, runId, "rejected");
    await w.execute(runId);
    const result = (await w.items(conversation)).find((i) => i.type === "tool_result");
    const message =
      result?.type === "tool_result" && result.outcome.kind === "error"
        ? result.outcome.error.message
        : "";
    expect(message).toContain("declined");
    expect(message).toContain("Do not offer it again");
  });

  it("pauses again, without a second approval or event, when the job is delivered twice", async () => {
    const w = world();
    const runId = await w.send(await w.conversation(), "refund me");
    await w.execute(runId);
    const before = await w.eventsOf(runId);
    // The worker died after storing the approval but before the run was marked as paused.
    await w.persistence.withTenant(w.tenantId, (r) =>
      r.runs.transition(runId, "requires_action", "resume"),
    );
    expect(await w.execute(runId)).toEqual({ kind: "requires_action" });
    expect(await approvalsOf(w, runId)).toHaveLength(1);
    expect(await w.eventsOf(runId)).toEqual(before);
  });

  it("asks for no approval for a tool that does not need one", async () => {
    const w = createWorld({
      script: scripts.requiresApproval("pay__refund", args, "Refunded."),
      tools: [tool("pay__refund")],
      skills: { pay__refund: ok(1) },
    });
    const runId = await w.send(await w.conversation(), "refund me");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });
    expect(await approvalsOf(w, runId)).toEqual([]);
    expect(w.skills.effects[0]?.approved).toBeUndefined();
  });
});
