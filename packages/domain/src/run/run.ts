import type { BotVersionId, ConversationId, ItemId, RunId, TenantId } from "../shared/ids";
import type { DomainError, ToolError } from "../shared/errors";
import type { JsonObject, JsonValue } from "../shared/json";
import type { Instant } from "../shared/time";
import type { Usage } from "../shared/usage";
import type { CallId } from "../shared/ids";
import type { RunStatus } from "./state-machine";

/** One execution of the agent loop for one incoming message. The central aggregate. */
export interface Run {
  readonly id: RunId;
  readonly tenantId: TenantId;
  readonly conversationId: ConversationId;
  /** Pinned at creation from the conversation. The worker loads this snapshot, never "latest". */
  readonly botVersionId: BotVersionId;
  readonly status: RunStatus;
  /** The user message item this run answers. */
  readonly triggerItemId: ItemId;
  /** Set by the cancel endpoint, observed by the worker at a safe point. */
  readonly cancelRequested: boolean;
  readonly createdAt: Instant;
  readonly startedAt?: Instant;
  readonly finishedAt?: Instant;
  /** Present only when `status` is `failed`. */
  readonly error?: DomainError;
}

export interface ToolCallRequest {
  readonly callId: CallId;
  readonly skill: string;
  readonly arguments: JsonObject;
}

export type FinishReason = "stop" | "tool_calls" | "length";

/** One model call plus the tool calls it asked for. Persisted before any tool call is acted on. */
export interface Step {
  readonly runId: RunId;
  readonly tenantId: TenantId;
  readonly index: number;
  /** `acting` until every tool call of the step has a result, then `completed`. */
  readonly status: "acting" | "completed";
  readonly text: string;
  readonly toolCalls: readonly ToolCallRequest[];
  readonly finishReason: FinishReason;
  readonly usage: Usage;
  readonly createdAt: Instant;
}

export const stepIdempotencyKey = (runId: RunId, stepIndex: number, callId: CallId): string =>
  `${runId}:${String(stepIndex)}:${callId}`;

export type { JsonValue, ToolError };
