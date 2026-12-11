import type { Instant } from "@chatbot/domain";

/** The only source of time for `domain` and `application`. */
export interface Clock {
  now(): Instant;
}

/** The only source of ids and randomness for `domain` and `application`. Ids are opaque strings. */
export interface IdGenerator {
  next(): string;
}

/** A cryptographic digest. `domain` and `application` have no Node globals, so it is a port. */
export interface Digest {
  /** SHA-256 of the text as UTF-8, in lower-case hex. */
  sha256Hex(text: string): string;
}
