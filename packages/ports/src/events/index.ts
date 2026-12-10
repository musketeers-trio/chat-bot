import type { RunEvent, RunEventPayload, RunId, TenantId } from "@chatbot/domain";

export interface RunStreamRef {
  readonly tenantId: TenantId;
  readonly runId: RunId;
}

/** Lets a reader stop a `follow` (for example when the HTTP client disconnected). */
export interface StopSignal {
  readonly aborted: boolean;
}

export interface ReadEventsOptions {
  /** `follow` ends soon after this turns true. It never cancels the run. */
  readonly stop?: StopSignal;
  /** Return only events with an id greater than this. Omit to replay from the start. */
  readonly afterId?: number;
}

export interface EventBus {
  /**
   * Appends an event with the next sequential id for the run. A repeated `dedupeKey` for the same
   * run returns the event stored the first time, so a re-delivered job never duplicates events.
   */
  publish(ref: RunStreamRef, payload: RunEventPayload, dedupeKey: string): Promise<RunEvent>;
  /** Replay in id order. This is what `Last-Event-ID` resume uses. */
  read(ref: RunStreamRef, options?: ReadEventsOptions): Promise<readonly RunEvent[]>;
  /**
   * Replays from `afterId`, then follows live events. Ends after the `done` event. Breaking out
   * of the loop only stops this reader: it never cancels the run.
   */
  follow(ref: RunStreamRef, options?: ReadEventsOptions): AsyncIterable<RunEvent>;
}
