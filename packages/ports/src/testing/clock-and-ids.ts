import { asInstant, type Instant } from "@chatbot/domain";

import type { Clock, Digest, IdGenerator } from "../platform";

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

/** Deterministic stand-in for a digest: the same text gives the same value, a different text a different one. */
export class FakeDigest implements Digest {
  sha256Hex(text: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i += 1) {
      h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    }
    return `fake${h.toString(16).padStart(8, "0")}${String(text.length)}`;
  }
}
