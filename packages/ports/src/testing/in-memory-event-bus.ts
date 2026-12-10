import type { RunEvent, RunEventPayload } from "@chatbot/domain";

import { sleep } from "./builders";
import type { EventBus, ReadEventsOptions, RunStreamRef } from "../events";

interface Stream {
  readonly events: RunEvent[];
  readonly byKey: Map<string, RunEvent>;
  waiters: (() => void)[];
}

export class InMemoryEventBus implements EventBus {
  private readonly streams = new Map<string, Stream>();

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
    return Promise.resolve(event);
  }

  read(ref: RunStreamRef, options: ReadEventsOptions = {}): Promise<readonly RunEvent[]> {
    const after = options.afterId ?? 0;
    return Promise.resolve(this.stream(ref).events.filter((e) => e.id > after));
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
      if (pending.length === 0) {
        await Promise.race([
          new Promise<void>((resolve) => stream.waiters.push(resolve)),
          sleep(50),
        ]);
      }
    }
  }

  private stream(ref: RunStreamRef): Stream {
    const key = `${ref.tenantId}:${ref.runId}`;
    let stream = this.streams.get(key);
    if (stream === undefined) {
      stream = { events: [], byKey: new Map(), waiters: [] };
      this.streams.set(key, stream);
    }
    return stream;
  }
}
