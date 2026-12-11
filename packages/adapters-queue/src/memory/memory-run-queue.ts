import type { RunId } from "@chatbot/domain";
import type { RunJob, RunJobConsumer, RunJobHandler, RunQueue } from "@chatbot/ports";

export interface MemoryRunQueueOptions {
  /** Delivery attempts per job, including the first. */
  readonly maxAttempts?: number;
  /** Base of the exponential backoff between attempts. */
  readonly backoffMs?: number;
  /** Finished jobs remembered (so enqueueing a run twice stays a no-op). Older ones are forgotten. */
  readonly keepFinished?: number;
}

/** The first job of a run is its run id. A resume adds its key, so it is not taken for a duplicate. */
const jobIdOf = (job: RunJob): string =>
  job.resumeKey === undefined ? job.runId : `${job.runId}_resume_${job.resumeKey}`;

interface Entry {
  readonly job: RunJob;
  state: "waiting" | "active" | "finished";
  attempts: number;
  readyAt: number;
}

/**
 * Single-process `RunQueue` and consumer, for deployments with one instance and no Redis
 * (the standalone mode). Same contract as the BullMQ queue: `jobId = runId`, retries with
 * backoff, one job at a time. Jobs live in memory: a restart loses the ones still waiting, so
 * use BullMQ whenever more than one instance runs or work must survive a restart.
 */
export class MemoryRunQueue implements RunQueue, RunJobConsumer {
  private readonly entries = new Map<string, Entry>();
  private handler: RunJobHandler | undefined;
  private closed = false;
  private running: Promise<void> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly maxAttempts: number;
  private readonly backoffMs: number;
  private readonly keepFinished: number;

  constructor(options: MemoryRunQueueOptions = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.backoffMs = options.backoffMs ?? 1_000;
    this.keepFinished = options.keepFinished ?? 1_000;
  }

  /** Jobs currently remembered (waiting, active, or recently finished). */
  get size(): number {
    return this.entries.size;
  }

  enqueue(job: RunJob): Promise<void> {
    const id = jobIdOf(job);
    if (!this.entries.has(id)) {
      this.entries.set(id, { job, state: "waiting", attempts: 0, readyAt: 0 });
      this.kick();
    }
    return Promise.resolve();
  }

  remove(runId: RunId): Promise<boolean> {
    const entry = this.entries.get(runId);
    if (entry?.state !== "waiting") return Promise.resolve(false);
    this.entries.delete(runId);
    return Promise.resolve(true);
  }

  start(handler: RunJobHandler): Promise<void> {
    this.handler = handler;
    this.closed = false;
    this.kick();
    return Promise.resolve();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.handler = undefined;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    await this.running;
  }

  private kick(): void {
    if (this.closed || this.handler === undefined || this.running !== undefined) return;
    this.running = this.drain().finally(() => {
      this.running = undefined;
      if (this.hasReady()) this.kick();
    });
  }

  private hasReady(): boolean {
    const now = Date.now();
    return [...this.entries.values()].some((e) => e.state === "waiting" && e.readyAt <= now);
  }

  private async drain(): Promise<void> {
    for (;;) {
      const handler = this.handler;
      if (this.closed || handler === undefined) return;
      const now = Date.now();
      const waiting = [...this.entries.values()].filter((e) => e.state === "waiting");
      const entry = waiting.find((e) => e.readyAt <= now);
      if (entry === undefined) {
        this.scheduleWakeUp(waiting, now);
        return;
      }
      entry.state = "active";
      entry.attempts += 1;
      try {
        await handler(entry.job, {
          attempt: entry.attempts,
          maxAttempts: this.maxAttempts,
          isLastAttempt: entry.attempts >= this.maxAttempts,
        });
        entry.state = "finished";
      } catch {
        if (entry.attempts >= this.maxAttempts) {
          entry.state = "finished";
        } else {
          entry.state = "waiting";
          entry.readyAt = Date.now() + this.backoffMs * 2 ** (entry.attempts - 1);
        }
      }
      this.forgetOldFinished();
    }
  }

  private scheduleWakeUp(waiting: readonly Entry[], now: number): void {
    if (waiting.length === 0 || this.timer !== undefined) return;
    const next = Math.min(...waiting.map((e) => e.readyAt));
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.kick();
      },
      Math.max(0, next - now),
    );
    this.timer.unref();
  }

  private forgetOldFinished(): void {
    const finished = [...this.entries.entries()].filter(([, e]) => e.state === "finished");
    for (const [id] of finished.slice(0, Math.max(0, finished.length - this.keepFinished))) {
      this.entries.delete(id);
    }
  }
}
