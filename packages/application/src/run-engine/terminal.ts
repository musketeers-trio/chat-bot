import { ZERO_USAGE, addUsage, type Run, type RunEventPayload, type Usage } from "@chatbot/domain";
import type { EventBus, Persistence } from "@chatbot/ports";

export interface TerminalDeps {
  readonly persistence: Persistence;
  readonly events: EventBus;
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
}
