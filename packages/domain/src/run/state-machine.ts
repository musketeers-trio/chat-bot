import { domainError, type DomainError } from "../shared/errors";
import { err, ok, type Result } from "../shared/result";

export const RUN_STATUSES = [
  "queued",
  "in_progress",
  "requires_action",
  "completed",
  "failed",
  "cancelled",
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_EVENTS = [
  "take",
  "require_action",
  "resume",
  "complete",
  "fail",
  "cancel",
] as const;
export type RunTransitionEvent = (typeof RUN_EVENTS)[number];

export type TerminalRunStatus = "completed" | "failed" | "cancelled";

/** `(state, event) -> state`. A missing entry is an illegal transition. See run-lifecycle.md section 5. */
export const RUN_TRANSITIONS: Readonly<
  Record<RunStatus, Readonly<Partial<Record<RunTransitionEvent, RunStatus>>>>
> = {
  queued: { take: "in_progress", cancel: "cancelled" },
  in_progress: {
    require_action: "requires_action",
    complete: "completed",
    fail: "failed",
    cancel: "cancelled",
  },
  requires_action: { resume: "in_progress", cancel: "cancelled", fail: "failed" },
  completed: {},
  failed: {},
  cancelled: {},
};

export const isTerminalStatus = (status: RunStatus): status is TerminalRunStatus =>
  status === "completed" || status === "failed" || status === "cancelled";

export function transitionRun(
  from: RunStatus,
  event: RunTransitionEvent,
): Result<RunStatus, DomainError> {
  const to = RUN_TRANSITIONS[from][event];
  if (to === undefined) {
    return err(
      domainError("INVALID_STATE_TRANSITION", `Run cannot ${event} from ${from}`, "platform", {
        from,
        event,
      }),
    );
  }
  return ok(to);
}
