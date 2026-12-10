import type { JobAttempt, RunJob, RunJobHandler } from "@chatbot/ports";

import type { RunEngineDeps } from "./deps";
import { executeRun } from "./execute-run";
import { failExhaustedRun } from "./fail-exhausted";

/**
 * The thin shell a queue consumer calls. An infrastructure failure is rethrown so the queue
 * retries; on the last attempt the run is failed instead, so it never hangs in `in_progress`.
 */
export function processRunJob(deps: RunEngineDeps): RunJobHandler {
  return async (job: RunJob, attempt: JobAttempt): Promise<void> => {
    try {
      await executeRun(deps, job);
    } catch (error) {
      deps.logger.error("run.job.failed", {
        runId: job.runId,
        attempt: attempt.attempt,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      if (!attempt.isLastAttempt) throw error;
      await failExhaustedRun(deps, job);
    }
  };
}
