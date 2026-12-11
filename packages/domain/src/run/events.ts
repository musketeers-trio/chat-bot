import type { BotVersionId, CallId, RunId } from "../shared/ids";
import type { DomainError, ToolError } from "../shared/errors";
import type { JsonObject, JsonValue } from "../shared/json";
import type { Usage } from "../shared/usage";
import type { TerminalRunStatus } from "./state-machine";

/** Canonical events. Dotted lowercase names. Public payloads are frozen later in `contracts`. */
export type RunEventPayload =
  | { readonly type: "run.created"; readonly runId: RunId; readonly botVersionId: BotVersionId }
  | { readonly type: "run.step.started"; readonly stepIndex: number }
  | { readonly type: "run.step.completed"; readonly stepIndex: number; readonly usage: Usage }
  | { readonly type: "message.delta"; readonly stepIndex: number; readonly text: string }
  | {
      readonly type: "tool_call.delta";
      readonly stepIndex: number;
      readonly callId: CallId;
      readonly argumentsFragment: string;
    }
  | {
      readonly type: "tool_call.ready";
      readonly stepIndex: number;
      readonly callId: CallId;
      readonly skill: string;
      readonly arguments: JsonObject;
    }
  | {
      readonly type: "tool.result";
      readonly stepIndex: number;
      readonly callId: CallId;
      readonly summary: JsonValue;
    }
  | {
      readonly type: "tool.error";
      readonly stepIndex: number;
      readonly callId: CallId;
      readonly error: ToolError;
    }
  | {
      readonly type: "run.requires_action";
      readonly stepIndex: number;
      readonly callId: CallId;
      readonly skill: string;
      /** Exactly what the person is asked to confirm. */
      readonly arguments: JsonObject;
      /** To echo back when deciding: it binds the decision to these arguments. */
      readonly inputHash: string;
    }
  | { readonly type: "usage"; readonly usage: Usage }
  | { readonly type: "error"; readonly error: DomainError }
  | { readonly type: "run.completed"; readonly status: "completed" }
  | { readonly type: "run.failed"; readonly status: "failed" }
  | { readonly type: "run.cancelled"; readonly status: "cancelled" }
  | { readonly type: "done"; readonly status: TerminalRunStatus };

export type RunEventType = RunEventPayload["type"];

/** An event with its sequential per-run id, assigned by the event bus. Order is per run only. */
export type RunEvent = RunEventPayload & {
  readonly id: number;
  readonly runId: RunId;
};
