import { domainError, isTerminalStatus } from "@chatbot/domain";
import type { RunJob } from "@chatbot/ports";

import type { RunEngineDeps } from "./deps";
import { emitTerminalEvents } from "./terminal";

/**
 * The queue gave up on a job after its last attempt: fail the run with INTERNAL_ERROR so it does
 * not stay `in_progress` forever. A `queued` run is taken first because the state machine has
 * no direct `queued -> failed` edge.
 */
export async function failExhaustedRun(deps: RunEngineDeps, job: RunJob): Promise<void> {
  const { tenantId, runId } = job;
  const run = await deps.persistence.withTenant(tenantId, (r) => r.runs.get(runId));
  if (run === undefined || isTerminalStatus(run.status)) return;
  const error = domainError("INTERNAL_ERROR", "The run could not be completed", "platform");
  const failed = await deps.persistence.withTenant(tenantId, async (r) => {
    let status = run.status;
    if (status === "queued") {
      const taken = await r.runs.transition(runId, "queued", "take", {
        startedAt: deps.clock.now(),
      });
      if (!taken.ok) return undefined;
      status = taken.value.status;
    }
    const result = await r.runs.transition(runId, status, "fail", {
      finishedAt: deps.clock.now(),
      error,
    });
    return result.ok ? result.value : undefined;
  });
  if (failed !== undefined) await emitTerminalEvents(deps, failed);
}
