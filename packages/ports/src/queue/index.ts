import type { RunId, TenantId } from "@chatbot/domain";

/** Ids only. Never secrets or message content. */
export interface RunJob {
  readonly tenantId: TenantId;
  readonly runId: RunId;
  /**
   * Set when a paused run goes back to a worker (an approval was decided). The first job of a run
   * is identified by the run id alone, so without a key a resume would be dropped as a duplicate.
   * The same key twice is still one job.
   */
  readonly resumeKey?: string;
}

export interface RunQueue {
  /** `jobId = runId` (plus the resume key, when there is one). Enqueueing the same job twice is a no-op. */
  enqueue(job: RunJob): Promise<void>;
  /** Removes a job that has not started. Resolves false when it already started or is unknown. */
  remove(runId: RunId): Promise<boolean>;
}

export interface JobAttempt {
  /** 1 for the first delivery. */
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly isLastAttempt: boolean;
}

/** A handler that throws gets the job redelivered until the attempts run out. */
export type RunJobHandler = (job: RunJob, attempt: JobAttempt) => Promise<void>;

export interface RunJobConsumer {
  start(handler: RunJobHandler): Promise<void>;
  /** Stop taking jobs and let the current one finish. */
  close(): Promise<void>;
}
