import type { RunId, TenantId } from "@chatbot/domain";

/** Ids only. Never secrets or message content. */
export interface RunJob {
  readonly tenantId: TenantId;
  readonly runId: RunId;
}

export interface RunQueue {
  /** `jobId = runId`. Enqueueing the same run twice is a no-op. */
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
