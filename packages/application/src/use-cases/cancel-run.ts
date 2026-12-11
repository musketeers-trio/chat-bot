import {
  domainError,
  err,
  isTerminalStatus,
  ok,
  type DomainError,
  type Result,
  type Run,
  type RunId,
  type TenantId,
} from "@chatbot/domain";
import type { Clock, EventBus, Persistence, RunQueue } from "@chatbot/ports";

import type { ActivityRecorder } from "../activity";
import { emitTerminalEvents } from "../run-engine/terminal";

export interface CancelRunDeps {
  readonly persistence: Persistence;
  readonly queue: RunQueue;
  readonly events: EventBus;
  readonly clock: Clock;
  /** When present, a run cancelled here is also written to the activity log. */
  readonly activity?: ActivityRecorder;
}

export interface CancelRunCommand {
  readonly tenantId: TenantId;
  readonly runId: RunId;
}

/**
 * Explicit cancel (run-lifecycle.md section 10). Closing a connection never gets here.
 * - queued or requires_action: cancelled now.
 * - in_progress: the flag is set and the worker stops at its next safe point.
 * - terminal: a no-op that returns the run.
 */
export async function cancelRun(
  deps: CancelRunDeps,
  command: CancelRunCommand,
): Promise<Result<Run, DomainError>> {
  const notFound = err(domainError("RESOURCE_NOT_FOUND", "Run not found", "tenant"));
  const outcome = await deps.persistence.withTenant(command.tenantId, async (r) => {
    const run = await r.runs.get(command.runId);
    if (run === undefined) return undefined;
    if (isTerminalStatus(run.status)) return { run, cancelledNow: false };
    if (run.status === "queued" || run.status === "requires_action") {
      const moved = await r.runs.transition(run.id, run.status, "cancel", {
        finishedAt: deps.clock.now(),
      });
      if (moved.ok) return { run: moved.value, cancelledNow: true };
    }
    // in_progress, or a worker took the run first: flag it.
    const flagged = await r.runs.requestCancel(run.id);
    return flagged === undefined ? undefined : { run: flagged, cancelledNow: false };
  });
  if (outcome === undefined) return notFound;
  if (outcome.cancelledNow) {
    await deps.queue.remove(outcome.run.id);
    await emitTerminalEvents(deps, outcome.run);
  }
  return ok(outcome.run);
}
