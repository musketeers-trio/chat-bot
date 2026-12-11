import type { RunId } from "@chatbot/domain";

import type { RunJob, RunJobConsumer, RunJobHandler, RunQueue } from "../queue";

interface Entry {
  readonly job: RunJob;
  state: "waiting" | "active" | "finished";
  attempts: number;
}

/** In-memory queue that behaves like the BullMQ one: jobId = runId, redelivery on failure. */
export class InMemoryRunQueue implements RunQueue, RunJobConsumer {
  private readonly entries = new Map<string, Entry>();
  private handler: RunJobHandler | undefined;
  private closed = false;
  private inFlight: Promise<void> = Promise.resolve();
  private readonly maxAttempts: number;

  constructor(options: { maxAttempts?: number } = {}) {
    this.maxAttempts = options.maxAttempts ?? 3;
  }

  enqueue(job: RunJob): Promise<void> {
    const id = job.resumeKey === undefined ? job.runId : `${job.runId}_resume_${job.resumeKey}`;
    if (!this.entries.has(id)) {
      this.entries.set(id, { job, state: "waiting", attempts: 0 });
      this.schedule();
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
    this.schedule();
    return Promise.resolve();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.handler = undefined;
    await this.inFlight;
  }

  /** Jobs that are still waiting or running. Useful for asserting a drained queue. */
  get pending(): number {
    return [...this.entries.values()].filter((e) => e.state !== "finished").length;
  }

  private schedule(): void {
    this.inFlight = this.inFlight.then(() => this.drain());
  }

  private async drain(): Promise<void> {
    for (;;) {
      const handler = this.handler;
      if (this.closed || handler === undefined) return;
      const entry = [...this.entries.values()].find((e) => e.state === "waiting");
      if (entry === undefined) return;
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
        entry.state = entry.attempts >= this.maxAttempts ? "finished" : "waiting";
      }
    }
  }
}
