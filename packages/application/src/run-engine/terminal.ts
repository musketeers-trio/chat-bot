import { ZERO_USAGE, addUsage, type Run, type RunEventPayload, type Usage } from "@chatbot/domain";
import type { EventBus, Persistence } from "@chatbot/ports";

import type { ActivityInput, ActivityRecorder } from "../activity";

export interface TerminalDeps {
  readonly persistence: Persistence;
  readonly events: EventBus;
  /** When present, the ending is also written to the activity log (idempotent, best effort). */
  readonly activity?: ActivityRecorder;
}

/** The activity-log line for a terminal run. A failure carries its code and who has to fix it. */
function endingOf(run: Run): ActivityInput | undefined {
  const base = { tenantId: run.tenantId, conversationId: run.conversationId, runId: run.id };
  switch (run.status) {
    case "completed":
      return { ...base, key: `run.completed:${run.id}`, kind: "run.completed", severity: "info" };
    case "failed":
      return {
        ...base,
        key: `run.failed:${run.id}`,
        kind: "run.failed",
        severity: "error",
        ...(run.error === undefined
          ? {}
          : { code: run.error.code, detail: { fault: run.error.fault } }),
      };
    case "cancelled":
      return { ...base, key: `run.cancelled:${run.id}`, kind: "run.cancelled", severity: "info" };
    default:
      return undefined;
  }
}

/**
 * Emits the closing events of a terminal run. Every event has a fixed dedupe key, so this is safe
 * to repeat: a crash between the status change and the events is repaired by the next delivery.
 */
export async function emitTerminalEvents(deps: TerminalDeps, run: Run): Promise<void> {
  const ref = { tenantId: run.tenantId, runId: run.id };
  const publish = (payload: RunEventPayload, key: string) => deps.events.publish(ref, payload, key);

  if (run.status === "completed") {
    const steps = await deps.persistence.withTenant(run.tenantId, (r) => r.steps.list(run.id));
    const usage = steps.reduce<Usage>((sum, s) => addUsage(sum, s.usage), ZERO_USAGE);
    await publish({ type: "usage", usage }, "terminal:usage");
    await publish({ type: "run.completed", status: "completed" }, "terminal:status");
  } else if (run.status === "failed") {
    if (run.error !== undefined)
      await publish({ type: "error", error: run.error }, "terminal:error");
    await publish({ type: "run.failed", status: "failed" }, "terminal:status");
  } else if (run.status === "cancelled") {
    await publish({ type: "run.cancelled", status: "cancelled" }, "terminal:status");
  } else {
    return;
  }
  await publish({ type: "done", status: run.status }, "terminal:done");
  const ending = endingOf(run);
  if (ending !== undefined) await deps.activity?.record(ending);
}
