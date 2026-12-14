import { PGlite } from "@electric-sql/pglite";
import {
  asCallId,
  DEFAULT_RUN_LIMITS,
  type RunEventPayload,
  type ToolDefinition,
} from "@chatbot/domain";
import type { LlmProvider, LlmRequest, SkillOutcome } from "@chatbot/ports";
import { CONV_1, RUN_1, TENANT_A } from "@chatbot/ports/testing";
import { InterruptResponseContent } from "@strands-agents/sdk";
import { describe, expect, it } from "vitest";

import { AGENT_STORE_SQL } from "../storage/schema";
import { pglitePool } from "../testing/pglite-pool";
import { answers, ScriptedLlm, toolThenAnswer, type Script } from "../testing/scripted-llm";
import { TenantSide } from "../testing/tenant-side";
import { createChildAgent } from "./child-agent";
import { runTurn, type ActivityLine } from "./run-turn";

const DEFS: readonly ToolDefinition[] = [
  {
    name: "crm__list_services",
    description: "Lists",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "crm__create_service",
    description: "Creates",
    inputSchema: { type: "object", properties: { name: { type: "string" } } },
    requiresApproval: true,
  },
];

async function setup(llm: LlmProvider, options: { deny?: string[]; tenant?: TenantSide } = {}) {
  const db = new PGlite();
  await db.exec(AGENT_STORE_SQL);
  const tenant = options.tenant ?? new TenantSide();
  const { agent } = await createChildAgent({
    tenantId: TENANT_A,
    userId: "user-1",
    conversationId: CONV_1,
    runId: RUN_1,
    llm,
    model: "model-1",
    skills: tenant,
    definitions: DEFS,
    pool: pglitePool(db),
    ...(options.deny === undefined ? {} : { deniedTools: options.deny }),
  });
  const events: RunEventPayload[] = [];
  const activity: ActivityLine[] = [];
  const run = (input: Parameters<typeof agent.stream>[0], limits = DEFAULT_RUN_LIMITS) =>
    runTurn({
      agent,
      input,
      limits,
      emit: (event) => events.push(event),
      activity: { record: (line) => void activity.push(line) },
    });
  return { agent, tenant, events, activity, run };
}

const types = (events: readonly RunEventPayload[]) => events.map((e) => e.type);
const loop: Script = () => ({ toolCalls: [{ name: "crm__list_services", arguments: {} }] });

describe("one turn as our run events (item 5)", () => {
  it("maps text, a tool call and its result, step usage and the end", async () => {
    const s = await setup(
      new ScriptedLlm("p", toolThenAnswer("crm__list_services", {}, "Hay tres")),
    );

    const status = await s.run("lista");

    expect(status).toBe("completed");
    const seen = types(s.events);
    for (const [a, b] of [
      ["run.step.started", "tool_call.ready"],
      ["tool_call.ready", "tool.result"],
      ["tool.result", "message.delta"],
      ["message.delta", "run.completed"],
      ["run.completed", "done"],
    ] as const) {
      expect(seen.indexOf(a)).toBeGreaterThanOrEqual(0);
      expect(seen.indexOf(b)).toBeGreaterThan(seen.indexOf(a));
    }
    expect(seen.filter((t) => t === "run.step.completed")).toHaveLength(2);
    expect(s.events.at(-1)).toEqual({ type: "done", status: "completed" });
    const text = s.events.flatMap((e) => (e.type === "message.delta" ? [e.text] : [])).join("");
    expect(text).toBe("Hay tres");
  });

  it("sends each step's usage and the total of the run (item 6)", async () => {
    const s = await setup(new ScriptedLlm("p", toolThenAnswer("crm__list_services", {}, "ok")));

    await s.run("lista");

    const steps = s.events.flatMap((e) => (e.type === "run.step.completed" ? [e.usage] : []));
    expect(steps.map((u) => [u.inputTokens, u.outputTokens])).toEqual([
      [10, 5],
      [10, 5],
    ]);
    const total = s.events.find((e) => e.type === "usage");
    expect(total?.type === "usage" && [total.usage.inputTokens, total.usage.outputTokens]).toEqual([
      20, 10,
    ]);
  });

  it("pauses for approval with the digest the person must echo, and no terminal event", async () => {
    const s = await setup(
      new ScriptedLlm("p", toolThenAnswer("crm__create_service", { name: "X" }, "ok")),
    );

    const status = await s.run("crea X");

    expect(status).toBe("requires_action");
    const pause = s.events.find((e) => e.type === "run.requires_action");
    expect(pause?.type === "run.requires_action" && pause.skill).toBe("crm__create_service");
    expect(pause?.type === "run.requires_action" && pause.arguments).toEqual({ name: "X" });
    expect(pause?.type === "run.requires_action" && pause.inputHash.length).toBe(64);
    expect(types(s.events)).not.toContain("done");
    expect(s.activity.map((a) => a.kind)).toContain("run.requires_action");
  });

  it("resumes with the person's answer and finishes", async () => {
    const s = await setup(
      new ScriptedLlm("p", toolThenAnswer("crm__create_service", { name: "X" }, "listo")),
    );
    await s.run("crea X");
    const pause = s.events.find((e) => e.type === "run.requires_action");
    const { digest, id } = pendingOf(s.agent, pause);

    const status = await s.run([
      new InterruptResponseContent({ interruptId: id, response: { approved: true, digest } }),
    ]);

    expect(status).toBe("completed");
    expect(s.tenant.effects).toHaveLength(1);
  });
});

function pendingOf(
  agent: Awaited<ReturnType<typeof setup>>["agent"],
  pause: RunEventPayload | undefined,
) {
  const hash = pause?.type === "run.requires_action" ? pause.inputHash : "";
  const interrupts = Object.values(
    (agent as unknown as { _interruptState: { interrupts: Record<string, { id: string }> } })
      ._interruptState.interrupts,
  );
  return { digest: hash, id: interrupts[0]?.id ?? "" };
}

describe("limits (item 4)", () => {
  const fails = (events: readonly RunEventPayload[]) => {
    const error = events.find((e) => e.type === "error");
    return error?.type === "error" ? error.error : undefined;
  };

  it("stops at the step limit with our error code", async () => {
    const s = await setup(new ScriptedLlm("p", loop));

    const status = await s.run("lista", { ...DEFAULT_RUN_LIMITS, maxSteps: 2 });

    expect(status).toBe("failed");
    expect(fails(s.events)?.code).toBe("RUN_LIMIT_EXCEEDED");
    expect(fails(s.events)?.details).toEqual({ limit: "max_steps" });
    expect(s.events.at(-1)).toEqual({ type: "done", status: "failed" });
  });

  it("stops at the token budget", async () => {
    const s = await setup(new ScriptedLlm("p", loop));

    const status = await s.run("lista", { ...DEFAULT_RUN_LIMITS, tokenBudget: 20 });

    expect(status).toBe("failed");
    expect(fails(s.events)?.details).toEqual({ limit: "token_budget" });
  });

  it("stops at the timeout, and a cancel from outside is a cancel, not a failure", async () => {
    const slow: LlmProvider = {
      id: "slow",
      capabilities: () => ({
        contextWindowTokens: 1000,
        maxOutputTokens: 100,
        parallelToolCalls: false,
      }),
      stream: (_request: LlmRequest) =>
        (async function* () {
          await new Promise((r) => setTimeout(r, 400));
          yield { type: "text_delta" as const, text: "tarde" };
          yield {
            type: "finish" as const,
            reason: "stop" as const,
            usage: { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0 },
          };
        })(),
    };
    const timed = await setup(slow);
    expect(await timed.run("hola", { ...DEFAULT_RUN_LIMITS, timeoutMs: 80 })).toBe("failed");
    expect(fails(timed.events)?.details).toEqual({ limit: "timeout" });

    const cancelled = await setup(slow);
    const running = cancelled.run("hola");
    await new Promise((r) => setTimeout(r, 80));
    cancelled.agent.cancel();
    expect(await running).toBe("cancelled");
    expect(cancelled.events.at(-1)).toEqual({ type: "done", status: "cancelled" });
  });
});

describe("failures and the activity log (item 7)", () => {
  it("turns a provider failure into our error and logs it as the company's problem", async () => {
    const s = await setup(
      new ScriptedLlm("p", () => ({
        error: { code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" },
      })),
    );

    const status = await s.run("hola");

    expect(status).toBe("failed");
    const error = s.events.find((e) => e.type === "error");
    expect(error?.type === "error" && error.error.code).toBe("LLM_KEY_INVALID");
    expect(s.activity).toContainEqual(
      expect.objectContaining({ kind: "run.failed", severity: "error", code: "LLM_KEY_INVALID" }),
    );
  });

  it("rethrows a platform failure so the job is retried, instead of telling the model", async () => {
    const boom: LlmProvider = {
      id: "boom",
      capabilities: () => ({
        contextWindowTokens: 1000,
        maxOutputTokens: 100,
        parallelToolCalls: false,
      }),
      stream: () => {
        throw new Error("socket hang up");
      },
    };
    const s = await setup(boom);

    await expect(s.run("hola")).rejects.toThrow();
    expect(types(s.events)).not.toContain("done");
  });

  it("logs a skill that fails and tells the model as data", async () => {
    const tenant = new TenantSide();
    const failing = {
      execute: (): Promise<SkillOutcome> =>
        Promise.resolve({ ok: false, error: { code: "skill.error.http", message: "502" } }),
    };
    tenant.execute = failing.execute;
    const s = await setup(
      new ScriptedLlm("p", toolThenAnswer("crm__list_services", {}, "no pude")),
      { tenant },
    );

    const status = await s.run("lista");

    expect(status).toBe("completed");
    expect(s.events.find((e) => e.type === "tool.error")).toMatchObject({
      error: { code: "skill.error.http" },
    });
    expect(s.activity.map((a) => a.kind)).toContain("skill.failed");
  });
});

describe("a policy that only restricts (item 7)", () => {
  it("never runs a tool the company's policy denies, and the model is told", async () => {
    const llm = new ScriptedLlm("p", toolThenAnswer("crm__list_services", {}, "no se pudo"));
    const s = await setup(llm, { deny: ["crm__list_services"] });

    await s.run("lista");

    expect(s.tenant.effects).toHaveLength(0);
    const last = llm.requests.at(-1)?.messages.at(-1);
    expect(last?.role === "tool" && last.isError).toBe(true);
    expect(asCallId("x")).toBe("x");
    expect(answers("x")).toBeTypeOf("function");
  });
});
