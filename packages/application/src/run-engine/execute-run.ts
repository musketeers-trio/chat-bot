import {
  ZERO_USAGE,
  asItemId,
  capLimits,
  canonicalJson,
  domainError,
  evaluateStopCondition,
  isTerminalStatus,
  missingSkillMessage,
  stepIdempotencyKey,
  totalTokens,
  type DomainError,
  type JsonValue,
  type NewItem,
  type Run,
  type RunConfiguration,
  type RunEventPayload,
  type RunLimits,
  type Step,
  type StopDecision,
  type TerminalRunStatus,
  type ToolCallRequest,
  type ToolOutcome,
  type Usage,
  type ToolDefinition,
} from "@chatbot/domain";
import type { LlmFailure, LlmProvider, Logger, RunJob, Span } from "@chatbot/ports";

import { buildContext } from "../services/context-window";
import type { RunEngineDeps } from "./deps";
import { withPlatformRules } from "./platform-rules";
import { emitTerminalEvents } from "./terminal";

export type RunOutcome =
  | { readonly kind: "completed" | "failed" | "cancelled" | "requires_action" }
  | { readonly kind: "waiting" | "not_found" | "lost_race" }
  | { readonly kind: "already_terminal"; readonly status: TerminalRunStatus };

const MAX_TOOL_OUTPUT_CHARS = 8_000;

interface Ctx {
  readonly deps: RunEngineDeps;
  /** The provider chosen for this run (the company's own, or the engine default). */
  readonly llm: LlmProvider;
  readonly run: Run;
  readonly config: RunConfiguration;
  readonly limits: RunLimits;
  readonly ref: { readonly tenantId: Run["tenantId"]; readonly runId: Run["id"] };
  readonly root: Span;
  readonly log: Logger;
}

type ItemBody = NewItem extends infer T
  ? T extends unknown
    ? Omit<T, "id" | "tenantId" | "conversationId" | "runId" | "key" | "createdAt">
    : never
  : never;

/**
 * The durable agent loop (run-lifecycle.md section 4). Safe to call twice for the same run: it
 * reloads persisted state and continues. Throws only for infrastructure failures, which the
 * queue retries (see `processRunJob`).
 */
export async function executeRun(deps: RunEngineDeps, job: RunJob): Promise<RunOutcome> {
  const { tenantId, runId } = job;
  const load = () => deps.persistence.withTenant(tenantId, (r) => r.runs.get(runId));
  let run = await load();
  if (run === undefined) return { kind: "not_found" };
  if (isTerminalStatus(run.status)) {
    await emitTerminalEvents(deps, run);
    return { kind: "already_terminal", status: run.status };
  }
  if (run.status === "requires_action") return { kind: "waiting" };

  if (run.status === "queued") {
    const taken = await deps.persistence.withTenant(tenantId, (r) =>
      r.runs.transition(runId, "queued", "take", { startedAt: deps.clock.now() }),
    );
    run = await load();
    if (run === undefined) return { kind: "not_found" };
    if (!taken.ok) {
      if (isTerminalStatus(run.status)) {
        await emitTerminalEvents(deps, run);
        return { kind: "already_terminal", status: run.status };
      }
      if (run.status !== "in_progress") return { kind: "lost_race" };
    }
  }

  const root = deps.tracer.startSpan("invoke_agent", {
    tenantId,
    conversationId: run.conversationId,
    runId,
    botVersionId: run.botVersionId,
  });
  const log = deps.logger.child({
    tenantId,
    conversationId: run.conversationId,
    runId,
    traceId: root.traceId,
  });
  try {
    await deps.events.publish(
      { tenantId, runId },
      { type: "run.created", runId, botVersionId: run.botVersionId },
      "run.created",
    );
    const config = await deps.configurations.load(run.botVersionId);
    const base = { deps, llm: deps.llm, run, root, log, ref: { tenantId, runId } };
    if (config === undefined) {
      return finish(
        { ...base, config: emptyConfig(run), limits: deps.limits },
        await failWith(
          { ...base, config: emptyConfig(run), limits: deps.limits },
          domainError("INTERNAL_ERROR", "The pinned bot version could not be loaded", "platform"),
        ),
      );
    }
    let llm = deps.llm;
    let runConfig = config;
    if (deps.resolveLlm !== undefined) {
      const chosen = await deps.resolveLlm(run);
      if (!chosen.ok) {
        const failed: Ctx = { ...base, config, limits: deps.limits };
        return finish(failed, await failWith(failed, chosen.error));
      }
      llm = chosen.value.llm;
      if (chosen.value.model !== undefined) runConfig = { ...config, model: chosen.value.model };
    }
    if (deps.resolveTools !== undefined) {
      runConfig = {
        ...runConfig,
        tools: mergeTools(runConfig.tools, await deps.resolveTools(run)),
      };
    }
    const ctx: Ctx = {
      ...base,
      llm,
      config: { ...runConfig, systemPrompt: withPlatformRules(runConfig.systemPrompt) },
      limits: capLimits(runConfig.limits ?? {}, deps.limits),
    };
    log.info("run.started", { resumed: run.startedAt !== undefined });
    return finish(ctx, await drive(ctx));
  } catch (error) {
    root.end("error");
    log.error("run.crashed", { errorName: error instanceof Error ? error.name : "unknown" });
    throw error;
  }
}

/** The bot version's tools plus the resolved ones, in a stable order (it protects the prompt cache). */
function mergeTools(
  own: readonly ToolDefinition[],
  extra: readonly ToolDefinition[],
): readonly ToolDefinition[] {
  const taken = new Set(own.map((t) => t.name));
  const added = extra.filter((t) => !taken.has(t.name));
  return [...own, ...added].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const emptyConfig = (run: Run): RunConfiguration => ({
  botVersionId: run.botVersionId,
  systemPrompt: "",
  model: "",
  tools: [],
});

function finish(ctx: Ctx, outcome: RunOutcome): RunOutcome {
  ctx.root.end(outcome.kind === "failed" ? "error" : "ok");
  if (
    outcome.kind === "completed" ||
    outcome.kind === "failed" ||
    outcome.kind === "cancelled" ||
    outcome.kind === "requires_action"
  ) {
    ctx.deps.meter.record({
      type: "run.outcome",
      tenantId: ctx.ref.tenantId,
      outcome: outcome.kind,
    });
  }
  ctx.log.info("run.finished", { outcome: outcome.kind });
  return outcome;
}

async function drive(ctx: Ctx): Promise<RunOutcome> {
  for (;;) {
    const steps = await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
      r.steps.list(ctx.ref.runId),
    );
    const completed = steps.filter((s) => s.status === "completed").length;
    const tokens = steps.reduce((sum, s) => sum + totalTokens(s.usage), 0);
    const stop = await decide(ctx, completed, tokens);
    if (stop.stop) return applyStop(ctx, stop);

    const last = steps.at(-1);
    let step: Step;
    if (last?.status === "acting") {
      step = last;
    } else {
      const produced = await modelStep(ctx, steps.length);
      if (produced.kind === "ended") return produced.outcome;
      step = produced.step;
    }

    if (step.toolCalls.length === 0) return complete(ctx, step);

    const ended = await runTools(ctx, step);
    if (ended !== undefined) return ended;
    await markStepCompleted(ctx, step);
  }
}

async function decide(ctx: Ctx, completedSteps: number, tokens: number): Promise<StopDecision> {
  const run = await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
    r.runs.get(ctx.ref.runId),
  );
  return evaluateStopCondition({
    limits: ctx.limits,
    completedSteps,
    startedAt: run?.startedAt ?? ctx.deps.clock.now(),
    now: ctx.deps.clock.now(),
    totalTokens: tokens,
    cancelRequested: run?.cancelRequested ?? false,
  });
}

async function applyStop(
  ctx: Ctx,
  decision: Extract<StopDecision, { stop: true }>,
  partialText = "",
): Promise<RunOutcome> {
  if (decision.outcome === "cancelled") return cancelNow(ctx, partialText);
  return failWith(
    ctx,
    domainError("RUN_LIMIT_EXCEEDED", `The run reached its ${decision.limit} limit`, "tenant", {
      limit: decision.limit,
    }),
    partialText,
  );
}

// --- model step -------------------------------------------------------------------------------

type ModelStepResult =
  | { readonly kind: "step"; readonly step: Step }
  | { readonly kind: "ended"; readonly outcome: RunOutcome };

async function modelStep(ctx: Ctx, index: number): Promise<ModelStepResult> {
  const { deps, ref } = ctx;
  const stepKey = (suffix: string) => `step:${String(index)}:${suffix}`;
  const emit = (payload: RunEventPayload, key: string) => deps.events.publish(ref, payload, key);

  const run = await deps.persistence.withTenant(ref.tenantId, (r) => r.runs.get(ref.runId));
  if (run === undefined) throw new Error("run disappeared");
  const items = await deps.persistence.withTenant(ref.tenantId, (r) =>
    r.items.list(run.conversationId),
  );

  await emit({ type: "run.step.started", stepIndex: index }, stepKey("started"));

  const capabilities = ctx.llm.capabilities(ctx.config.model);
  const tools = ctx.config.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const built = buildContext({
    system: ctx.config.systemPrompt,
    tools,
    items,
    currentUserItemId: run.triggerItemId,
    budget: {
      contextWindowTokens: capabilities.contextWindowTokens,
      reserveTokens: Math.min(
        capabilities.maxOutputTokens,
        Math.floor(capabilities.contextWindowTokens / 4),
      ),
      maxToolOutputChars: MAX_TOOL_OUTPUT_CHARS,
    },
  });
  if (!built.ok) {
    return {
      kind: "ended",
      outcome: await failWith(
        ctx,
        domainError(
          "RUN_LIMIT_EXCEEDED",
          "The conversation does not fit the model window",
          "tenant",
          {
            limit: "token_budget",
            estimatedTokens: built.error.estimatedTokens,
          },
        ),
      ),
    };
  }
  if (built.value.droppedItems > 0) {
    await appendItems(ctx, [
      [
        stepKey("compaction"),
        {
          type: "system_event",
          event: "compaction",
          details: {
            droppedItems: built.value.droppedItems,
            truncatedToolOutputs: built.value.truncatedToolOutputs,
            stepIndex: index,
          },
        },
      ],
    ]);
    ctx.log.info("run.context.compacted", {
      stepIndex: index,
      droppedItems: built.value.droppedItems,
    });
  }

  const startedAt = deps.clock.now();
  const chat = deps.tracer.startSpan(
    "chat",
    {
      tenantId: ref.tenantId,
      conversationId: run.conversationId,
      runId: ref.runId,
      stepIndex: index,
      model: ctx.config.model,
      provider: ctx.llm.id,
    },
    ctx.root,
  );

  let text = "";
  let deltas = 0;
  let fragments = 0;
  let finishReason: Step["finishReason"] = "stop";
  let usage: Usage = ZERO_USAGE;
  let failure: LlmFailure | undefined;
  let finished = false;
  const calls = new Map<string, ToolCallRequest>();
  const reasoning: { provider: string; payload: JsonValue }[] = [];
  const completedSteps = (await listSteps(ctx)).filter((s) => s.status === "completed").length;

  for await (const part of ctx.llm.stream({
    model: ctx.config.model,
    system: ctx.config.systemPrompt,
    messages: built.value.messages,
    tools,
  })) {
    if (part.type === "text_delta") {
      const stop = await decide(ctx, completedSteps, 0);
      if (stop.stop) {
        chat.end("error");
        return { kind: "ended", outcome: await applyStop(ctx, stop, text) };
      }
      text += part.text;
      await emit(
        { type: "message.delta", stepIndex: index, text: part.text },
        stepKey(`delta:${String(deltas)}`),
      );
      deltas += 1;
    } else if (part.type === "tool_call_delta") {
      await emit(
        {
          type: "tool_call.delta",
          stepIndex: index,
          callId: part.callId,
          argumentsFragment: part.argumentsFragment,
        },
        stepKey(`call-delta:${String(fragments)}`),
      );
      fragments += 1;
    } else if (part.type === "tool_call") {
      calls.set(part.callId, { callId: part.callId, skill: part.name, arguments: part.arguments });
    } else if (part.type === "reasoning") {
      reasoning.push({ provider: part.provider, payload: part.payload });
    } else if (part.type === "finish") {
      finishReason = part.reason;
      usage = part.usage;
      finished = true;
    } else {
      failure = part.error;
    }
  }

  if (failure !== undefined || !finished) {
    chat.setAttributes({ errorCode: failure?.code ?? "INTERNAL_ERROR" });
    chat.end("error");
    const error: DomainError =
      failure === undefined
        ? domainError("INTERNAL_ERROR", "The model stream ended without a result", "platform")
        : domainError(failure.code, failure.message, failure.fault, failure.details);
    return { kind: "ended", outcome: await failWith(ctx, error, text) };
  }

  const toolCalls = [...calls.values()];
  const step: Step = {
    runId: ref.runId,
    tenantId: ref.tenantId,
    index,
    status: "acting",
    text,
    toolCalls,
    finishReason,
    usage,
    createdAt: deps.clock.now(),
  };
  // Persist, then act: the step and its tool calls are durable before any tool runs.
  const saved = await deps.persistence.withTenant(ref.tenantId, async (r) => {
    const stored = await r.steps.saveIfAbsent(step);
    const drafts: [string, ItemBody][] = reasoning.map((entry, n) => [
      stepKey(`reasoning:${String(n)}`),
      { type: "reasoning", provider: entry.provider, payload: entry.payload },
    ]);
    if (toolCalls.length > 0 && text !== "") {
      drafts.push([
        stepKey("text"),
        { type: "assistant_message", parts: [{ type: "text", text }] },
      ]);
    }
    for (const call of toolCalls) {
      drafts.push([
        stepKey(`call:${call.callId}`),
        { type: "tool_call", callId: call.callId, skill: call.skill, arguments: call.arguments },
      ]);
    }
    await r.items.append(drafts.map(([key, body]) => makeItem(ctx, run, key, body)));
    return stored;
  });

  chat.setAttributes({ usage });
  chat.end("ok");
  deps.meter.record({ type: "tokens", tenantId: ref.tenantId, usage, model: ctx.config.model });
  deps.meter.record({
    type: "step.latency",
    tenantId: ref.tenantId,
    ms: deps.clock.now() - startedAt,
  });
  ctx.log.info("run.step.persisted", {
    stepIndex: index,
    toolCalls: toolCalls.length,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
  });
  return { kind: "step", step: saved };
}

// --- tool calls -------------------------------------------------------------------------------

async function runTools(ctx: Ctx, step: Step): Promise<RunOutcome | undefined> {
  const { deps, ref } = ctx;
  for (const call of step.toolCalls) {
    const resultKey = `step:${String(step.index)}:result:${call.callId}`;
    const run = await requireRun(ctx);
    const existing = await deps.persistence.withTenant(ref.tenantId, (r) =>
      r.items.findByKey(run.conversationId, resultKey),
    );
    if (existing?.type === "tool_result") {
      // Resumed after a crash: the result is stored, so only (idempotently) re-emit its events.
      await emitToolEvents(ctx, step.index, call, existing.outcome);
      continue;
    }

    const steps = await listSteps(ctx);
    const stop = await decide(
      ctx,
      steps.filter((s) => s.status === "completed").length,
      steps.reduce((sum, s) => sum + totalTokens(s.usage), 0),
    );
    if (stop.stop && (stop.outcome === "cancelled" || isTimeout(stop))) return applyStop(ctx, stop);

    await deps.events.publish(
      ref,
      {
        type: "tool_call.ready",
        stepIndex: step.index,
        callId: call.callId,
        skill: call.skill,
        arguments: call.arguments,
      },
      `step:${String(step.index)}:ready:${call.callId}`,
    );

    const definition = ctx.config.tools.find((t) => t.name === call.skill);
    let outcome: ToolOutcome | undefined;
    let approved = false;
    if (definition === undefined) {
      outcome = toolError("skill.error.not_allowed", missingSkillMessage(call.skill));
    } else if (definition.requiresApproval === true) {
      const gate = await approvalGate(ctx, step.index, call);
      if (gate.kind === "waiting") return gate.outcome;
      if (gate.kind === "rejected") {
        outcome = toolError(
          "skill.error.rejected",
          `The person declined ${call.skill}, so it was not done. That is their choice: acknowledge it in a few words. Do not offer it again unless they ask for it.`,
        );
      } else {
        approved = true;
      }
    }
    outcome ??= (await capReached(ctx, run.conversationId, call.skill))
      ? toolError(
          "skill.error.retry_cap_exceeded",
          `The skill ${call.skill} failed too many times in this run`,
        )
      : await executeTool(ctx, run, step.index, call, approved);

    await appendItems(ctx, [[resultKey, { type: "tool_result", callId: call.callId, outcome }]]);
    await emitToolEvents(ctx, step.index, call, outcome);
  }
  return undefined;
}

const isTimeout = (stop: Extract<StopDecision, { stop: true }>): boolean =>
  stop.outcome === "failed" && stop.limit === "timeout";

const toolError = (code: string, message: string): ToolOutcome => ({
  kind: "error",
  error: { code, message },
});

async function executeTool(
  ctx: Ctx,
  run: Run,
  stepIndex: number,
  call: ToolCallRequest,
  approved: boolean,
): Promise<ToolOutcome> {
  const { deps, ref } = ctx;
  const span = deps.tracer.startSpan(
    "execute_tool",
    {
      tenantId: ref.tenantId,
      conversationId: run.conversationId,
      runId: ref.runId,
      stepIndex,
      toolName: call.skill,
      callId: call.callId,
    },
    ctx.root,
  );
  const startedAt = deps.clock.now();
  try {
    // A thrown error is a platform failure: it propagates, the job is retried, the model never sees it.
    const result = await deps.skills.execute({
      tenantId: ref.tenantId,
      runId: ref.runId,
      stepIndex,
      callId: call.callId,
      skill: call.skill,
      arguments: call.arguments,
      ...(approved ? { approved: true as const } : {}),
      idempotencyKey: stepIdempotencyKey(ref.runId, stepIndex, call.callId),
    });
    deps.meter.record({
      type: "tool.latency",
      tenantId: ref.tenantId,
      tool: call.skill,
      ms: deps.clock.now() - startedAt,
    });
    if (result.ok) {
      span.end("ok");
      return { kind: "data", data: result.data };
    }
    span.setAttributes({ errorCode: result.error.code });
    span.end("error");
    deps.meter.record({
      type: "tool.error",
      tenantId: ref.tenantId,
      tool: call.skill,
      code: result.error.code,
    });
    return { kind: "error", error: result.error };
  } catch (error) {
    span.end("error");
    throw error;
  }
}

async function capReached(
  ctx: Ctx,
  conversationId: Run["conversationId"],
  skill: string,
): Promise<boolean> {
  const items = await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
    r.items.list(conversationId),
  );
  const skillOf = new Map<string, string>();
  for (const item of items) {
    if (item.type === "tool_call" && item.runId === ctx.ref.runId)
      skillOf.set(item.callId, item.skill);
  }
  let perTool = 0;
  let perRun = 0;
  for (const item of items) {
    if (item.type !== "tool_result" || item.runId !== ctx.ref.runId) continue;
    if (
      item.outcome.kind !== "error" ||
      item.outcome.error.code === "skill.error.retry_cap_exceeded"
    )
      continue;
    perRun += 1;
    if (skillOf.get(item.callId) === skill) perTool += 1;
  }
  return perTool >= ctx.limits.maxToolErrorsPerTool || perRun >= ctx.limits.maxToolErrorsPerRun;
}

async function emitToolEvents(
  ctx: Ctx,
  stepIndex: number,
  call: ToolCallRequest,
  outcome: ToolOutcome,
): Promise<void> {
  const key = `step:${String(stepIndex)}:outcome:${call.callId}`;
  if (outcome.kind === "data") {
    await ctx.deps.events.publish(
      ctx.ref,
      { type: "tool.result", stepIndex, callId: call.callId, summary: summarize(outcome.data) },
      key,
    );
  } else {
    await ctx.deps.events.publish(
      ctx.ref,
      { type: "tool.error", stepIndex, callId: call.callId, error: outcome.error },
      key,
    );
    // The skill's name and the stable code only: its message and arguments can hold tenant data.
    await ctx.deps.activity?.record({
      key: `skill.failed:${ctx.ref.runId}:${call.callId}`,
      tenantId: ctx.ref.tenantId,
      conversationId: ctx.run.conversationId,
      runId: ctx.ref.runId,
      kind: "skill.failed",
      severity: "warn",
      code: outcome.error.code,
      detail: { skill: call.skill },
    });
  }
}

/** Events carry a bounded summary, never an unbounded tool payload. */
function summarize(data: JsonValue): JsonValue {
  const json = JSON.stringify(data);
  return json.length <= 500 ? data : `${json.slice(0, 500)}...`;
}

type ApprovalGate =
  | { readonly kind: "approved" }
  | { readonly kind: "rejected" }
  | { readonly kind: "waiting"; readonly outcome: RunOutcome };

/**
 * A tool that needs confirmation runs only after a person approved this exact call. The approval
 * is stored first (persist, then act) and the run pauses; a decision resumes it. Safe to reach
 * twice: the approval and its event are idempotent, so a redelivered job just pauses again.
 */
async function approvalGate(
  ctx: Ctx,
  stepIndex: number,
  call: ToolCallRequest,
): Promise<ApprovalGate> {
  const { deps, ref } = ctx;
  const inputHash = deps.digest.sha256Hex(
    canonicalJson({ arguments: call.arguments, skill: call.skill }),
  );
  const approval = await deps.persistence.withTenant(ref.tenantId, (r) =>
    r.approvals.createIfAbsent({
      tenantId: ref.tenantId,
      runId: ref.runId,
      callId: call.callId,
      skill: call.skill,
      inputHash,
      status: "pending",
      createdAt: deps.clock.now(),
    }),
  );
  if (approval.status === "approved") return { kind: "approved" };
  if (approval.status === "rejected") return { kind: "rejected" };

  const moved = await deps.persistence.withTenant(ref.tenantId, (r) =>
    r.runs.transition(ref.runId, "in_progress", "require_action"),
  );
  if (!moved.ok) return { kind: "waiting", outcome: { kind: "lost_race" } };
  await deps.events.publish(
    ref,
    {
      type: "run.requires_action",
      stepIndex,
      callId: call.callId,
      skill: call.skill,
      arguments: call.arguments,
      inputHash: approval.inputHash,
    },
    `step:${String(stepIndex)}:requires-action:${call.callId}`,
  );
  ctx.log.info("run.requires_action", { stepIndex });
  // The skill's name only: the arguments are what the person is about to confirm, not log material.
  await deps.activity?.record({
    key: `run.requires_action:${ref.runId}:${call.callId}`,
    tenantId: ref.tenantId,
    conversationId: ctx.run.conversationId,
    runId: ref.runId,
    kind: "run.requires_action",
    severity: "info",
    detail: { skill: call.skill },
  });
  return { kind: "waiting", outcome: { kind: "requires_action" } };
}

// --- endings ----------------------------------------------------------------------------------

async function markStepCompleted(ctx: Ctx, step: Step): Promise<void> {
  await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
    r.steps.markCompleted(ctx.ref.runId, step.index),
  );
  await ctx.deps.events.publish(
    ctx.ref,
    { type: "run.step.completed", stepIndex: step.index, usage: step.usage },
    `step:${String(step.index)}:completed`,
  );
}

async function complete(ctx: Ctx, step: Step): Promise<RunOutcome> {
  const run = await requireRun(ctx);
  await appendItems(ctx, [
    [
      `final:${ctx.ref.runId}`,
      { type: "assistant_message", parts: [{ type: "text", text: step.text }] },
    ],
  ]);
  await markStepCompleted(ctx, step);
  return close(ctx, run, "complete", { finishedAt: ctx.deps.clock.now() }, "completed");
}

async function failWith(ctx: Ctx, error: DomainError, partialText = ""): Promise<RunOutcome> {
  const run = await requireRun(ctx);
  if (partialText !== "") await appendPartial(ctx, partialText);
  ctx.log.warn("run.failed", { code: error.code });
  return close(ctx, run, "fail", { finishedAt: ctx.deps.clock.now(), error }, "failed");
}

async function cancelNow(ctx: Ctx, partialText: string): Promise<RunOutcome> {
  const run = await requireRun(ctx);
  if (partialText !== "") await appendPartial(ctx, partialText);
  return close(ctx, run, "cancel", { finishedAt: ctx.deps.clock.now() }, "cancelled");
}

async function close(
  ctx: Ctx,
  run: Run,
  event: "complete" | "fail" | "cancel",
  patch: { finishedAt: Run["createdAt"]; error?: DomainError },
  kind: "completed" | "failed" | "cancelled",
): Promise<RunOutcome> {
  const moved = await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
    r.runs.transition(ctx.ref.runId, run.status, event, patch),
  );
  const finalRun = moved.ok ? moved.value : await requireRun(ctx);
  await emitTerminalEvents(ctx.deps, finalRun);
  return moved.ok || finalRun.status === kind
    ? { kind }
    : isTerminalStatus(finalRun.status)
      ? { kind: finalRun.status }
      : { kind: "lost_race" };
}

const appendPartial = (ctx: Ctx, text: string): Promise<void> =>
  appendItems(ctx, [
    [`partial:${ctx.ref.runId}`, { type: "assistant_message", parts: [{ type: "text", text }] }],
  ]);

// --- helpers ----------------------------------------------------------------------------------

const requireRun = async (ctx: Ctx): Promise<Run> => {
  const run = await ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) =>
    r.runs.get(ctx.ref.runId),
  );
  if (run === undefined) throw new Error("run disappeared");
  return run;
};

const listSteps = (ctx: Ctx): Promise<readonly Step[]> =>
  ctx.deps.persistence.withTenant(ctx.ref.tenantId, (r) => r.steps.list(ctx.ref.runId));

function makeItem(ctx: Ctx, run: Run, key: string, body: ItemBody): NewItem {
  return {
    ...body,
    id: asItemId(ctx.deps.ids.next()),
    tenantId: ctx.ref.tenantId,
    conversationId: run.conversationId,
    runId: ctx.ref.runId,
    key: `${ctx.ref.runId}:${key}`,
    createdAt: ctx.deps.clock.now(),
  };
}

async function appendItems(ctx: Ctx, drafts: readonly [string, ItemBody][]): Promise<void> {
  const run = await requireRun(ctx);
  await ctx.deps.persistence.withTenant(ctx.ref.tenantId, async (r) => {
    await r.items.append(drafts.map(([key, body]) => makeItem(ctx, run, key, body)));
  });
}
