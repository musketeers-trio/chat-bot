import { processRunJob, type RunEngineDeps } from "@chatbot/application";
import type { RunJobHandler } from "@chatbot/ports";

/**
 * Translates a queue job into `executeRun`. All logic lives in `application`: the processor
 * only supplies the dependencies. BullMQ may deliver a job twice; the engine makes that safe.
 */
export function createRunProcessor(engine: RunEngineDeps): RunJobHandler {
  return processRunJob(engine);
}
