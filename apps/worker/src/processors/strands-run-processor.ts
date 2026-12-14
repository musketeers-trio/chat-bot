import {
  approvalAnswer,
  createChildAgent,
  itemsToMessages,
  pendingApprovals,
  prepareRecovery,
  runTurn,
  type ActivityLine,
  type SqlPool,
} from "@chatbot/adapters-strands";
import {
  emitTerminalEvents,
  failExhaustedRun,
  withPlatformRules,
  type RunEngineDeps,
} from "@chatbot/application";
import {
  asItemId,
  canonicalJson,
  capLimits,
  isTerminalStatus,
  ZERO_USAGE,
  type DomainError,
  type NewItem,
  type Run,
  type RunEventPayload,
  type ToolCallRequest,
  type ToolDefinition,
  type ToolOutcome,
  type Usage,
} from "@chatbot/domain";
import type { RunJob, RunJobHandler } from "@chatbot/ports";

export interface StrandsProcessorDeps {
  /** The same dependencies the durable engine gets: persistence, events, providers, skills. */
  readonly engine: RunEngineDeps;
  /** Where the agents' sessions and memory live (`agent_kv`), connected as the runtime role. */
  readonly pool: SqlPool;
  /** What handles every job this engine cannot take. Nothing is touched before it is chosen. */
  readonly legacy: RunJobHandler;
  /** Tenants that use this engine. Empty means every tenant. */
  readonly tenants: ReadonlySet<string>;
  /** How often a cancel request is looked for while the model works. */
  readonly cancelPollMs?: number;
}

/** Where the session keeps the last item of the conversation it has seen. */
const SEEN = "itemsSeen";

/** What the durable engine publishes itself once the run is closed, so a turn must not. */
const CLOSING = new Set(["run.completed", "run.failed", "run.cancelled", "done", "usage", "error"]);

interface StepRecord {
  text: string;
  readonly calls: ToolCallRequest[];
  readonly results: Map<string, ToolOutcome>;
  usage: Usage;
}

/** The bot version's tools plus the resolved ones, in a stable order (it protects the prompt cache). */
function mergeTools(
  own: readonly ToolDefinition[],
  extra: readonly ToolDefinition[],
): readonly ToolDefinition[] {
  const taken = new Set(own.map((t) => t.name));
  return [...own, ...extra.filter((t) => !taken.has(t.name))].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
}

/**
 * Runs a job with the Strands agent runtime when it can, and hands every other job to the durable
 * engine. It decides before it writes anything, so a delegated job is untouched.
 *
 * Taken here: a queued or running run of an allowed tenant, whose bot has no tool that needs
 * approval, and whose configuration and provider resolve. Delegated: everything else, including a
 * run that already ended (the durable engine repairs its closing events) and any resolution error
 * (the durable engine fails the run with the right message).
 */
export function createStrandsRunProcessor(deps: StrandsProcessorDeps): RunJobHandler {
  return async (job, attempt) => {
    if (deps.tenants.size > 0 && !deps.tenants.has(job.tenantId)) return deps.legacy(job, attempt);
    try {
      const outcome = await runWithStrands(deps, job, attempt.attempt);
      if (outcome === "delegate") await deps.legacy(job, attempt);
    } catch (error) {
      deps.engine.logger.error("run.strands.failed", {
        runId: job.runId,
        attempt: attempt.attempt,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      if (!attempt.isLastAttempt) throw error;
      await failExhaustedRun(deps.engine, job);
    }
  };
}

async function runWithStrands(
  deps: StrandsProcessorDeps,
  job: RunJob,
  attemptNo: number,
): Promise<"handled" | "delegate"> {
  const { engine } = deps;
  const { tenantId, runId } = job;
  const load = () => engine.persistence.withTenant(tenantId, (r) => r.runs.get(runId));

  let run = await load();
  if (run === undefined || isTerminalStatus(run.status) || run.status === "requires_action") {
    return "delegate";
  }
  const config = await engine.configurations.load(run.botVersionId);
  if (config === undefined) return "delegate";

  let runConfig = config;
  let llm = engine.llm;
  if (engine.resolveLlm !== undefined) {
    const chosen = await engine.resolveLlm(run);
    if (!chosen.ok) return "delegate";
    llm = chosen.value.llm;
    if (chosen.value.model !== undefined) runConfig = { ...config, model: chosen.value.model };
  }
  if (engine.resolveTools !== undefined) {
    runConfig = {
      ...runConfig,
      tools: mergeTools(runConfig.tools, await engine.resolveTools(run)),
    };
  }
  if (run.status === "queued") {
    const taken = await engine.persistence.withTenant(tenantId, (r) =>
      r.runs.transition(runId, "queued", "take", { startedAt: engine.clock.now() }),
    );
    run = await load();
    if (run === undefined) return "handled";
    if (!taken.ok) {
      if (isTerminalStatus(run.status)) return "delegate";
      if (run.status !== "in_progress") return "handled";
    }
  }
  const current = run;

  await engine.events.publish(
    { tenantId, runId },
    { type: "run.created", runId, botVersionId: current.botVersionId },
    "run.created",
  );

  const { conversation, text, before } = await engine.persistence.withTenant(
    tenantId,
    async (r) => {
      const items = await r.items.list(current.conversationId);
      const trigger = items.find((i) => i.id === current.triggerItemId);
      return {
        conversation: await r.conversations.get(current.conversationId),
        text: trigger?.type === "user_message" ? trigger.text : undefined,
        // What happened in this conversation before the message this run answers.
        before: items.filter((i) => trigger !== undefined && i.sequence < trigger.sequence),
      };
    },
  );
  if (text === undefined)
    throw new Error("The message this run answers is not in the conversation");

  const { agent, bridge } = await createChildAgent({
    tenantId,
    userId:
      conversation?.endUserId ?? conversation?.userId ?? `conversation:${current.conversationId}`,
    conversationId: current.conversationId,
    runId,
    llm,
    model: runConfig.model,
    systemPrompt: withPlatformRules(runConfig.systemPrompt),
    skills: engine.skills,
    definitions: runConfig.tools,
    pool: deps.pool,
    // The pool's connection already is the runtime role.
    role: null,
  });

  // A run that was paused: the session knows which calls wait, the API stored the person's answer.
  const approvals = await engine.persistence.withTenant(tenantId, (r) =>
    r.approvals.listByRun(runId),
  );
  const waiting = pendingApprovals(agent);
  // Approvals exist but this session holds none: the durable engine paused the run, so it resumes it.
  if (waiting.length === 0 && approvals.length > 0) return "delegate";
  const answers: ReturnType<typeof approvalAnswer>[] = [];
  for (const pending of waiting) {
    const stored = approvals.find((a) => a.callId === pending.callId);
    // Not decided yet (a job delivered twice): nothing to do until the decision arrives.
    if (stored === undefined || stored.status === "pending") return "handled";
    answers.push(approvalAnswer(pending, stored.status === "approved"));
  }

  // The numbering of this turn's model calls goes on from the steps the run already has.
  const firstStep = (await engine.persistence.withTenant(tenantId, (r) => r.steps.list(runId)))
    .length;

  // The items are the truth; the session is the model's view of them. A new turn starts from the
  // view only if it has seen everything before this message. If anything else happened (a person
  // wrote, the durable engine answered, an earlier turn failed), it is rebuilt from the items.
  let rebuilt = false;
  if (waiting.length === 0 && firstStep === 0) {
    const expected = before.reduce((max, i) => Math.max(max, i.sequence), 0);
    if (Number(agent.appState.get(SEEN) ?? 0) !== expected) {
      agent.messages.length = 0;
      agent.messages.push(...itemsToMessages(before));
      agent.appState.set(SEEN, expected);
      rebuilt = true;
    }
  }

  // A job delivered again: finish what a dead worker left pending, or take back its half-done turn.
  const recovered = answers.length > 0 ? undefined : await prepareRecovery(agent, bridge);
  if (recovered === undefined && answers.length === 0 && !rebuilt) {
    const last = agent.messages.at(-1);
    const lastText = last?.content.map((b) => (b.type === "textBlock" ? b.text : "")).join("");
    if (last?.role === "user" && lastText === text) agent.messages.pop();
  }
  const input = answers.length > 0 ? answers : recovered === undefined ? text : [recovered];

  const steps = new Map<number, StepRecord>();
  const step = (index: number): StepRecord => {
    let record = steps.get(index);
    if (record === undefined) {
      record = { text: "", calls: [], results: new Map(), usage: ZERO_USAGE };
      steps.set(index, record);
    }
    return record;
  };
  const closing: { failure?: DomainError } = {};
  const pauses: Extract<RunEventPayload, { type: "run.requires_action" }>[] = [];
  let sequence = 0;
  let published: Promise<unknown> = Promise.resolve();
  const emit = (event: RunEventPayload) => {
    switch (event.type) {
      case "message.delta":
        step(event.stepIndex).text += event.text;
        break;
      case "tool_call.ready":
        step(event.stepIndex).calls.push({
          callId: event.callId,
          skill: event.skill,
          arguments: event.arguments,
        });
        break;
      case "tool.result":
        step(event.stepIndex).results.set(event.callId, { kind: "data", data: event.summary });
        break;
      case "tool.error":
        step(event.stepIndex).results.set(event.callId, { kind: "error", error: event.error });
        break;
      case "run.step.completed":
        step(event.stepIndex).usage = event.usage;
        break;
      case "error":
        closing.failure = event.error;
        break;
      case "run.requires_action":
        // Announced once the approval is stored and the run is paused, as the durable engine does.
        pauses.push(event);
        return;
      default:
        break;
    }
    if (CLOSING.has(event.type)) return;
    sequence += 1;
    const key = eventKey(event) ?? `strands:${String(attemptNo)}:${String(sequence)}`;
    published = published.then(() => engine.events.publish({ tenantId, runId }, event, key));
  };

  // Every line the turn writes except how the run ended: the closing events record that.
  const activity = {
    record: (line: ActivityLine) => {
      if (
        line.kind === "run.completed" ||
        line.kind === "run.failed" ||
        line.kind === "run.cancelled"
      ) {
        return;
      }
      return engine.activity?.record({
        tenantId,
        conversationId: current.conversationId,
        runId,
        key: `${line.kind}:${runId}:${line.key}`,
        kind: line.kind,
        severity: line.severity,
        ...(line.code === undefined ? {} : { code: line.code }),
        ...(line.detail === undefined ? {} : { detail: line.detail }),
      });
    },
  };

  const poll = setInterval(() => {
    void engine.persistence
      .withTenant(tenantId, (r) => r.runs.get(runId))
      .then((latest) => {
        if (latest?.cancelRequested === true) agent.cancel();
      })
      .catch(() => undefined);
  }, deps.cancelPollMs ?? 500);

  let status;
  try {
    status = await runTurn({
      agent,
      input,
      firstStep,
      limits: capLimits(runConfig.limits ?? {}, engine.limits),
      emit,
      activity,
    });
    await published;
  } finally {
    clearInterval(poll);
  }
  const ordered = [...steps.entries()].sort(([a], [b]) => a - b);

  if (status === "requires_action") {
    await persistTrail(engine, current, ordered, false, true);
    for (const pause of pauses) {
      await engine.persistence.withTenant(tenantId, (r) =>
        r.approvals.createIfAbsent({
          tenantId,
          runId,
          callId: pause.callId,
          skill: pause.skill,
          inputHash: approvalHash(engine, pause),
          status: "pending",
          createdAt: engine.clock.now(),
        }),
      );
    }
    const paused = await engine.persistence.withTenant(tenantId, (r) =>
      r.runs.transition(runId, "in_progress", "require_action"),
    );
    if (paused.ok) {
      for (const pause of pauses) {
        await engine.events.publish(
          { tenantId, runId },
          { ...pause, inputHash: approvalHash(engine, pause) },
          `step:${String(pause.stepIndex)}:requires-action:${pause.callId}`,
        );
      }
      engine.meter.record({ type: "run.outcome", tenantId, outcome: status });
    }
    return "handled";
  }

  await persistTrail(engine, current, ordered, status === "completed", false);
  if (status === "completed") {
    // The session has now seen every item of the conversation: say so, and keep it with the session.
    const all = await engine.persistence.withTenant(tenantId, (r) =>
      r.items.list(current.conversationId),
    );
    agent.appState.set(
      SEEN,
      all.reduce((max, i) => Math.max(max, i.sequence), 0),
    );
    await agent.sessionManager?.saveSnapshot({ target: agent, isLatest: true });
  }

  const event = status === "completed" ? "complete" : status === "failed" ? "fail" : "cancel";
  const moved = await engine.persistence.withTenant(tenantId, (r) =>
    r.runs.transition(runId, "in_progress", event, {
      finishedAt: engine.clock.now(),
      ...(closing.failure === undefined ? {} : { error: closing.failure }),
    }),
  );
  const finalRun = moved.ok ? moved.value : await load();
  if (finalRun !== undefined) await emitTerminalEvents(engine, finalRun);
  engine.meter.record({ type: "run.outcome", tenantId, outcome: status });
  return "handled";
}

/** Writes the steps and the conversation items, in the shape the durable engine writes them. */
async function persistTrail(
  engine: RunEngineDeps,
  run: Run,
  steps: readonly (readonly [number, StepRecord])[],
  completed: boolean,
  /** The run waits for an approval: its last step is still acting and there is no answer yet. */
  paused: boolean,
): Promise<void> {
  const base = (key: string) => ({
    id: asItemId(engine.ids.next()),
    tenantId: run.tenantId,
    conversationId: run.conversationId,
    runId: run.id,
    key: `${run.id}:${key}`,
    createdAt: engine.clock.now(),
  });
  const items: NewItem[] = [];
  for (const [index, record] of steps) {
    for (const call of record.calls) {
      items.push({
        ...base(`step:${String(index)}:call:${call.callId}`),
        type: "tool_call",
        callId: call.callId,
        skill: call.skill,
        arguments: call.arguments,
      });
      const outcome = record.results.get(call.callId);
      if (outcome !== undefined) {
        items.push({
          ...base(`step:${String(index)}:result:${call.callId}`),
          type: "tool_result",
          callId: call.callId,
          outcome,
        });
      }
    }
  }
  const text = steps.at(-1)?.[1].text ?? "";
  const lastIndex = steps.at(-1)?.[0];
  if (text !== "" && !paused) {
    items.push({
      ...base(`${completed ? "final" : "partial"}:${run.id}`),
      type: "assistant_message",
      parts: [{ type: "text", text }],
    });
  }

  await engine.persistence.withTenant(run.tenantId, async (r) => {
    for (const [index, record] of steps) {
      await r.steps.saveIfAbsent({
        runId: run.id,
        tenantId: run.tenantId,
        index,
        status: "acting",
        text: record.text,
        toolCalls: record.calls,
        finishReason: record.calls.length > 0 ? "tool_calls" : "stop",
        usage: record.usage,
        createdAt: engine.clock.now(),
      });
      if (!paused || index !== lastIndex) await r.steps.markCompleted(run.id, index);
    }
    if (items.length > 0) await r.items.append(items);
  });
}

/** The same hash the durable engine stores, so the API's decide endpoint accepts it unchanged. */
const approvalHash = (
  engine: RunEngineDeps,
  pause: Extract<RunEventPayload, { type: "run.requires_action" }>,
): string =>
  engine.digest.sha256Hex(canonicalJson({ arguments: pause.arguments, skill: pause.skill }));

/**
 * The durable engine's own keys for events that are the same on every attempt, so a retry does not
 * deliver them twice. Text deltas have none: they depend on what the model says.
 */
function eventKey(event: RunEventPayload): string | undefined {
  switch (event.type) {
    case "run.step.started":
      return `step:${String(event.stepIndex)}:started`;
    case "run.step.completed":
      return `step:${String(event.stepIndex)}:completed`;
    case "tool_call.ready":
      return `step:${String(event.stepIndex)}:ready:${event.callId}`;
    case "tool.result":
    case "tool.error":
      return `step:${String(event.stepIndex)}:outcome:${event.callId}`;
    default:
      return undefined;
  }
}
