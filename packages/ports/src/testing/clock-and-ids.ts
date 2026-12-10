import { asInstant, type Instant } from "@chatbot/domain";

import type { Clock, IdGenerator } from "../platform";

/** Time moves only when a test says so. */
export class FakeClock implements Clock {
  private current: number;

  constructor(startMs = 1_700_000_000_000) {
    this.current = startMs;
  }

  now(): Instant {
    return asInstant(this.current);
  }

  advance(ms: number): void {
    this.current += ms;
  }
}

/** `prefix-1`, `prefix-2`, ... No randomness. */
export class SequentialIdGenerator implements IdGenerator {
  private counter = 0;

  constructor(private readonly prefix = "id") {}

  next(): string {
    this.counter += 1;
    return `${this.prefix}-${String(this.counter)}`;
  }
}
