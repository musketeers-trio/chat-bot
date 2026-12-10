import type { RunEvent, RunEventPayload } from "@chatbot/domain";
import type { EventBus, ReadEventsOptions, RunStreamRef } from "@chatbot/ports";

export interface MemoryEventBusOptions {
  /** How long a run's events are kept after its `done` event. Default 10 minutes. */
  readonly retentionMs?: number;
  /** How often a `follow` loop looks at its stop signal while idle. */
  readonly pollMs?: number;
}

interface Stream {
  readonly events: RunEvent[];
  readonly byKey: Map<string, RunEvent>;
  waiters: (() => void)[];
}

/**
 * Single-process `EventBus` (the standalone mode, no Redis). Same contract as the Redis bus:
 * sequential ids per run, dedupe keys, replay by id, follow until `done`. Events live in this
 * process only, so it cannot serve a second instance, and a restart loses them (a finished run
 * is then read from the database instead).
 */
export class MemoryEventBus implements EventBus {
  private readonly streams = new Map<string, Stream>();
  private readonly retentionMs: number;
  private readonly pollMs: number;

  constructor(options: MemoryEventBusOptions = {}) {
    this.retentionMs = options.retentionMs ?? 10 * 60 * 1_000;
    this.pollMs = options.pollMs ?? 250;
  }

  /** Streams currently held. */
  get size(): number {
    return this.streams.size;
  }

  publish(ref: RunStreamRef, payload: RunEventPayload, dedupeKey: string): Promise<RunEvent> {
    const stream = this.stream(ref);
    const existing = stream.byKey.get(dedupeKey);
    if (existing !== undefined) return Promise.resolve(existing);
    const event = { ...payload, id: stream.events.length + 1, runId: ref.runId } as RunEvent;
    stream.events.push(event);
    stream.byKey.set(dedupeKey, event);
    const waiters = stream.waiters;
    stream.waiters = [];
    for (const wake of waiters) wake();
    if (payload.type === "done") {
      setTimeout(() => this.streams.delete(this.key(ref)), this.retentionMs).unref();
    }
    return Promise.resolve(event);
  }

  read(ref: RunStreamRef, options: ReadEventsOptions = {}): Promise<readonly RunEvent[]> {
    const after = options.afterId ?? 0;
    const stream = this.streams.get(this.key(ref));
    return Promise.resolve(stream === undefined ? [] : stream.events.filter((e) => e.id > after));
  }

  async *follow(ref: RunStreamRef, options: ReadEventsOptions = {}): AsyncIterable<RunEvent> {
    const stream = this.stream(ref);
    let cursor = options.afterId ?? 0;
    for (;;) {
      if (options.stop?.aborted === true) return;
      const pending = stream.events.filter((e) => e.id > cursor);
      for (const event of pending) {
        cursor = event.id;
        yield event;
        if (event.type === "done") return;
      }
      if (pending.length === 0) await this.waitForEvent(stream);
    }
  }

  private waitForEvent(stream: Stream): Promise<void> {
    return new Promise<void>((resolve) => {
      const wake = (): void => {
        clearTimeout(timer);
        stream.waiters = stream.waiters.filter((w) => w !== wake);
        resolve();
      };
      const timer = setTimeout(wake, this.pollMs);
      timer.unref();
      stream.waiters.push(wake);
    });
  }

  private key(ref: RunStreamRef): string {
    return `${ref.tenantId}:${ref.runId}`;
  }

  private stream(ref: RunStreamRef): Stream {
    const key = this.key(ref);
    let stream = this.streams.get(key);
    if (stream === undefined) {
      stream = { events: [], byKey: new Map(), waiters: [] };
      this.streams.set(key, stream);
    }
    return stream;
  }
}
