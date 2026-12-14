import {
  asCallId,
  domainError,
  type DomainError,
  type JsonObject,
  type RunEventPayload,
  type RunLimits,
  type Usage,
} from "@chatbot/domain";
import type { Agent, AgentResult, InvokeArgs } from "@strands-agents/sdk";

import { LlmProviderError } from "../model/llm-provider-model";

/** One line for the company's activity log. The composition root adapts it to `ActivityRecorder`. */
export interface ActivityLine {
  readonly key: string;
  readonly kind:
    "run.completed" | "run.failed" | "run.cancelled" | "run.requires_action" | "skill.failed";
  readonly severity: "info" | "warn" | "error";
  readonly code?: string;
  readonly detail?: JsonObject;
}

export interface RunTurnDeps {
  readonly agent: Agent;
  readonly input: InvokeArgs;
  readonly limits: RunLimits;
  /** The index of the first model call of this turn: the steps the run already has. */
  readonly firstStep?: number;
  readonly emit: (event: RunEventPayload) => void;
  readonly activity?: { record(line: ActivityLine): void | Promise<void> };
}

export type TurnStatus = "completed" | "failed" | "cancelled" | "requires_action";

const ZERO: Usage = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningTokens: 0 };

function providerFailure(error: unknown): LlmProviderError | undefined {
  for (let e: unknown = error; e instanceof Error; e = e.cause) {
    if (e instanceof LlmProviderError) return e;
  }
  return undefined;
}

const LIMIT_OF_STOP: Readonly<Partial<Record<string, "max_steps" | "token_budget">>> = {
  limitTurns: "max_steps",
  limitTotalTokens: "token_budget",
};

/**
 * Runs one turn of a child agent and speaks our language: the canonical run events, the limits of
 * the run, the usage of every step, and the activity log. Strands drives the loop; this is the
 * border where its events become ours.
 *
 * A failure of the provider ends the run as `failed`. Any other failure is a platform failure and
 * is rethrown, so the job is retried and the model never sees it.
 */
export async function runTurn(deps: RunTurnDeps): Promise<TurnStatus> {
  const { agent, emit } = deps;
  let step = deps.firstStep ?? 0;
  let stepUsage = ZERO;
  let total = ZERO;
  const state = { timedOut: false };
  let logged = 0;
  const log = (line: Omit<ActivityLine, "key">) =>
    deps.activity?.record({ ...line, key: `${line.kind}:${String((logged += 1))}` });

  const timer = setTimeout(() => {
    state.timedOut = true;
    agent.cancel();
  }, deps.limits.timeoutMs);

  const finish = (
    status: "completed" | "failed" | "cancelled",
    error?: DomainError,
  ): TurnStatus => {
    if (error !== undefined) emit({ type: "error", error });
    emit({ type: "usage", usage: total });
    emit({ type: `run.${status}` } as RunEventPayload);
    emit({ type: "done", status });
    void log({
      kind: `run.${status}`,
      severity: status === "failed" ? "error" : "info",
      ...(error === undefined ? {} : { code: error.code }),
    });
    return status;
  };

  try {
    const stream = agent.stream(deps.input, {
      limits: {
        turns: deps.limits.maxSteps,
        ...(deps.limits.tokenBudget === undefined ? {} : { totalTokens: deps.limits.tokenBudget }),
      },
    });
    let result: AgentResult;
    for (;;) {
      const next = await stream.next();
      if (next.done === true) {
        result = next.value;
        break;
      }
      const event = next.value;
      switch (event.type) {
        case "beforeModelCallEvent":
          emit({ type: "run.step.started", stepIndex: step });
          break;
        case "modelStreamUpdateEvent": {
          const inner = event.event;
          if (inner.type === "modelContentBlockDeltaEvent" && inner.delta.type === "textDelta") {
            emit({ type: "message.delta", stepIndex: step, text: inner.delta.text });
          } else if (inner.type === "modelMetadataEvent" && inner.usage !== undefined) {
            stepUsage = {
              ...ZERO,
              inputTokens: inner.usage.inputTokens,
              outputTokens: inner.usage.outputTokens,
            };
          }
          break;
        }
        case "afterModelCallEvent":
          total = {
            ...total,
            inputTokens: total.inputTokens + stepUsage.inputTokens,
            outputTokens: total.outputTokens + stepUsage.outputTokens,
          };
          emit({ type: "run.step.completed", stepIndex: step, usage: stepUsage });
          stepUsage = ZERO;
          step += 1;
          break;
        case "beforeToolCallEvent":
          emit({
            type: "tool_call.ready",
            stepIndex: Math.max(step - 1, 0),
            callId: asCallId(event.toolUse.toolUseId),
            skill: event.toolUse.name,
            arguments: event.toolUse.input as JsonObject,
          });
          break;
        case "afterToolCallEvent": {
          const callId = asCallId(event.toolUse.toolUseId);
          const text = event.result.content
            .map((b) =>
              b.type === "textBlock"
                ? b.text
                : b.type === "jsonBlock"
                  ? JSON.stringify(b.json)
                  : "",
            )
            .join("");
          if (event.result.status === "error") {
            const match = /^(?:Error: )?(\S+): (.*)$/s.exec(text);
            const error = { code: match?.[1] ?? "skill.error.http", message: match?.[2] ?? text };
            emit({ type: "tool.error", stepIndex: Math.max(step - 1, 0), callId, error });
            void log({ kind: "skill.failed", severity: "warn", code: error.code });
          } else {
            emit({
              type: "tool.result",
              stepIndex: Math.max(step - 1, 0),
              callId,
              summary: text.slice(0, 500),
            });
          }
          break;
        }
        default:
          break;
      }
    }

    if (result.stopReason === "interrupt") {
      for (const interrupt of result.interrupts ?? []) {
        const reason = interrupt.reason as {
          tool: string;
          arguments: JsonObject;
          digest: string;
          callId: string;
        };
        emit({
          type: "run.requires_action",
          stepIndex: Math.max(step - 1, 0),
          callId: asCallId(reason.callId),
          skill: reason.tool,
          arguments: reason.arguments,
          inputHash: reason.digest,
        });
      }
      void log({ kind: "run.requires_action", severity: "info" });
      return "requires_action";
    }
    const limit = LIMIT_OF_STOP[result.stopReason];
    if (limit !== undefined) return finish("failed", limitError(limit));
    if (result.stopReason === "cancelled") {
      return state.timedOut ? finish("failed", limitError("timeout")) : finish("cancelled");
    }
    return finish("completed");
  } catch (error) {
    const failure = providerFailure(error);
    if (failure === undefined) throw error;
    const { code, message, fault, details } = failure.failure;
    return finish("failed", domainError(code, message, fault, details));
  } finally {
    clearTimeout(timer);
  }
}

const limitError = (limit: "max_steps" | "token_budget" | "timeout"): DomainError =>
  domainError("RUN_LIMIT_EXCEEDED", `The run reached its ${limit} limit`, "tenant", { limit });
