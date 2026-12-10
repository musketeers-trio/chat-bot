import type { Brand } from "./ids";

/** A point in time as epoch milliseconds. Formatting to ISO-8601 happens at the API edge. */
export type Instant = Brand<number, "Instant">;

export const asInstant = (epochMs: number): Instant => epochMs as Instant;
