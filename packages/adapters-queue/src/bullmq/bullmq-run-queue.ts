import type { RunId } from "@chatbot/domain";
import type { RunJob, RunJobConsumer, RunJobHandler, RunQueue } from "@chatbot/ports";
import { Queue, Worker, type ConnectionOptions } from "bullmq";

export interface BullRunQueueOptions {
  readonly redisUrl: string;
  /** Defaults to `runs`. */
  readonly queueName?: string;
  readonly concurrency?: number;
  /** Delivery attempts per job, including the first. */
  readonly maxAttempts?: number;
  /** Base of the exponential backoff between attempts. */
  readonly backoffMs?: number;
  /** A worker that stops renewing its lock for this long is considered dead. */
  readonly lockDurationMs?: number;
  readonly stalledIntervalMs?: number;
}

/** BullMQ needs connection options (not a shared client) so its workers can block safely. */
export function connectionFromUrl(redisUrl: string): ConnectionOptions {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: url.port === "" ? 6379 : Number(url.port),
    ...(url.username === "" ? {} : { username: decodeURIComponent(url.username) }),
    ...(url.password === "" ? {} : { password: decodeURIComponent(url.password) }),
    ...(url.pathname.length > 1 ? { db: Number(url.pathname.slice(1)) } : {}),
    ...(url.protocol === "rediss:" ? { tls: {} } : {}),
  };
}

/**
 * BullMQ `RunQueue` and consumer. `jobId = runId`, so enqueueing a run twice is a no-op.
 * Payloads carry ids only. A job may run twice (stalled recovery, retries): the run engine's
 * persist-then-act rule makes that safe, so nothing here assumes exactly-once.
 * Redis must run with `maxmemory-policy noeviction`.
 */
export class BullRunQueue implements RunQueue, RunJobConsumer {
  private readonly queue: Queue<RunJob>;
  private worker: Worker<RunJob> | undefined;
  private readonly connection: ConnectionOptions;
  private readonly name: string;
  private readonly maxAttempts: number;

  constructor(private readonly options: BullRunQueueOptions) {
    this.connection = connectionFromUrl(options.redisUrl);
    this.name = options.queueName ?? "runs";
    this.maxAttempts = options.maxAttempts ?? 3;
    this.queue = new Queue<RunJob>(this.name, {
      connection: this.connection,
      defaultJobOptions: {
        attempts: this.maxAttempts,
        backoff: { type: "exponential", delay: options.backoffMs ?? 1_000 },
        removeOnComplete: { age: 3_600 },
        removeOnFail: { age: 86_400 },
      },
    });
  }

  async enqueue(job: RunJob): Promise<void> {
    // Ids only: never message content or secrets.
    // A resume has its own job id: the run's first job may still be remembered as finished, and
    // the same id would be dropped as a duplicate. BullMQ ids cannot contain ":".
    const jobId = job.resumeKey === undefined ? job.runId : `${job.runId}_resume_${job.resumeKey}`;
    await this.queue.add("run", { tenantId: job.tenantId, runId: job.runId }, { jobId });
  }

  async remove(runId: RunId): Promise<boolean> {
    const job = await this.queue.getJob(runId);
    if (job === undefined) return false;
    const state = await job.getState();
    if (state !== "waiting" && state !== "delayed" && state !== "prioritized") return false;
    try {
      await job.remove();
      return true;
    } catch {
      return false; // a worker took it between the state check and the removal
    }
  }

  start(handler: RunJobHandler): Promise<void> {
    this.worker = new Worker<RunJob>(
      this.name,
      async (job) => {
        const attempt = job.attemptsMade + 1;
        await handler(job.data, {
          attempt,
          maxAttempts: this.maxAttempts,
          isLastAttempt: attempt >= this.maxAttempts,
        });
      },
      {
        connection: this.connection,
        concurrency: this.options.concurrency ?? 1,
        lockDuration: this.options.lockDurationMs ?? 30_000,
        stalledInterval: this.options.stalledIntervalMs ?? 30_000,
        maxStalledCount: 3,
      },
    );
    // A failed job is retried by BullMQ; the error itself is handled by the handler's own logging.
    this.worker.on("error", () => undefined);
    return this.worker.waitUntilReady().then(() => undefined);
  }

  /** Graceful: stop taking jobs and let the current one finish. */
  async close(): Promise<void> {
    await this.worker?.close();
    this.worker = undefined;
  }

  /** Closes the consumer and the producer connection. */
  async shutdown(): Promise<void> {
    await this.close();
    await this.queue.close();
  }

  /** Test hook: drops the worker without finishing or releasing its job, like a killed process. */
  async crash(): Promise<void> {
    await this.worker?.close(true);
    this.worker = undefined;
  }
}
