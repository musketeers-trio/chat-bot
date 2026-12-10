import type { RunEvent, RunEventPayload } from "@chatbot/domain";
import type { EventBus, ReadEventsOptions, RunStreamRef } from "@chatbot/ports";
import type { Redis } from "ioredis";

export interface RedisEventBusOptions {
  /** Prepended to every key. Lets tests and environments share one Redis. */
  readonly keyPrefix?: string;
  /** How long a run's stream is kept after its `done` event. Proposal: 24 hours. */
  readonly retentionSeconds?: number;
  /** How long one blocking read waits before looping again. */
  readonly blockMs?: number;
}

/**
 * Atomically: return the stored event for a repeated dedupe key; otherwise take the next
 * sequential id and append it as stream entry `<id>-0`, so the stream id IS the event id.
 * KEYS: stream, dedupe hash, counter. ARGV: dedupe key, payload JSON.
 * Returns { id, payload JSON }.
 */
const PUBLISH_SCRIPT = `
local existing = redis.call('HGET', KEYS[2], ARGV[1])
if existing then
  local entry = redis.call('XRANGE', KEYS[1], existing .. '-0', existing .. '-0')
  return { existing, entry[1][2][2] }
end
local id = redis.call('INCR', KEYS[3])
redis.call('XADD', KEYS[1], id .. '-0', 'e', ARGV[2])
redis.call('HSET', KEYS[2], ARGV[1], id)
return { tostring(id), ARGV[2] }
`;

type StreamEntry = [string, string[]];

/**
 * Redis Streams, one per run, with sequential ids. Items and steps in Postgres stay the source
 * of truth: if Redis loses a stream the events can be rebuilt (the engine re-emits terminal
 * events on the next delivery). Redis must run with `maxmemory-policy noeviction`.
 */
export class RedisEventBus implements EventBus {
  private readonly prefix: string;
  private readonly retentionSeconds: number;
  private readonly blockMs: number;

  constructor(
    private readonly redis: Redis,
    options: RedisEventBusOptions = {},
  ) {
    this.prefix = options.keyPrefix ?? "events:";
    this.retentionSeconds = options.retentionSeconds ?? 24 * 60 * 60;
    this.blockMs = options.blockMs ?? 1_000;
  }

  async publish(ref: RunStreamRef, payload: RunEventPayload, dedupeKey: string): Promise<RunEvent> {
    const keys = this.keys(ref);
    const [id, json] = (await this.redis.eval(
      PUBLISH_SCRIPT,
      3,
      keys.stream,
      keys.dedupe,
      keys.counter,
      dedupeKey,
      JSON.stringify(payload),
    )) as [string, string];
    if (payload.type === "done") {
      await this.redis
        .multi()
        .expire(keys.stream, this.retentionSeconds)
        .expire(keys.dedupe, this.retentionSeconds)
        .expire(keys.counter, this.retentionSeconds)
        .exec();
    }
    return this.toEvent(ref, Number(id), json);
  }

  async read(ref: RunStreamRef, options: ReadEventsOptions = {}): Promise<readonly RunEvent[]> {
    const entries = (await this.redis.xrange(
      this.keys(ref).stream,
      `(${String(options.afterId ?? 0)}-0`,
      "+",
    )) as StreamEntry[];
    return entries.map((entry) => this.fromEntry(ref, entry));
  }

  async *follow(ref: RunStreamRef, options: ReadEventsOptions = {}): AsyncIterable<RunEvent> {
    const { stream } = this.keys(ref);
    // A blocking read holds its connection, so each follower gets its own.
    const reader = this.redis.duplicate();
    let cursor = options.afterId ?? 0;
    try {
      for (;;) {
        if (options.stop?.aborted === true) return;
        const result = await reader.xread(
          "BLOCK",
          this.blockMs,
          "STREAMS",
          stream,
          `${String(cursor)}-0`,
        );
        for (const entry of result?.[0]?.[1] ?? []) {
          const event = this.fromEntry(ref, entry);
          cursor = event.id;
          yield event;
          if (event.type === "done") return;
        }
      }
    } finally {
      reader.disconnect();
    }
  }

  private keys(ref: RunStreamRef) {
    // The hash tag keeps all three keys of a run in one cluster slot.
    const base = `${this.prefix}{${ref.tenantId}:${ref.runId}}`;
    return { stream: `${base}:stream`, dedupe: `${base}:dedupe`, counter: `${base}:seq` };
  }

  private fromEntry(ref: RunStreamRef, [streamId, fields]: StreamEntry): RunEvent {
    return this.toEvent(ref, Number(streamId.split("-")[0]), fields[1] ?? "{}");
  }

  private toEvent(ref: RunStreamRef, id: number, json: string): RunEvent {
    return { ...(JSON.parse(json) as RunEventPayload), id, runId: ref.runId };
  }
}
