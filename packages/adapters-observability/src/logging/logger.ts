import type { LogFields, Logger } from "@chatbot/ports";
import { pino, type Logger as PinoInstance } from "pino";

export interface LoggerOptions {
  readonly level: "debug" | "info" | "warn" | "error";
  /** Defaults to stdout. Tests pass a collector. */
  readonly destination?: { write(line: string): void };
  readonly base?: LogFields;
}

const SECRET_KEYS = [
  "llmKey",
  "apiKey",
  "api_key",
  "signingSecret",
  "webhookSecret",
  "secret",
  "authorization",
  "Authorization",
  "token",
  "endUserToken",
  "claims",
  "password",
];

/** pino redacts one wildcard level per `*`, so cover several depths. */
const REDACT_PATHS = SECRET_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`, `*.*.*.${key}`]);

/** Key shapes that must never reach a log line even inside free text. */
const KEY_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/g,
  /whsec_[A-Za-z0-9_]+/g,
  /eut_[A-Za-z0-9]+/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];

const MAX_DEPTH = 6;

function scrub(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return KEY_PATTERNS.reduce((text, pattern) => text.replace(pattern, "[REDACTED]"), value);
  }
  if (depth >= MAX_DEPTH || typeof value !== "object" || value === null) return value;
  if (value instanceof Error) return { name: value.name, message: scrub(value.message) };
  if (Array.isArray(value)) return value.map((entry) => scrub(entry, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, scrub(entry, depth + 1)]),
  );
}

class PinoLogger implements Logger {
  constructor(private readonly pino: PinoInstance) {}

  debug(message: string, fields?: LogFields): void {
    this.pino.debug(scrub(fields ?? {}) as object, scrub(message) as string);
  }
  info(message: string, fields?: LogFields): void {
    this.pino.info(scrub(fields ?? {}) as object, scrub(message) as string);
  }
  warn(message: string, fields?: LogFields): void {
    this.pino.warn(scrub(fields ?? {}) as object, scrub(message) as string);
  }
  error(message: string, fields?: LogFields): void {
    this.pino.error(scrub(fields ?? {}) as object, scrub(message) as string);
  }
  child(bindings: LogFields): Logger {
    return new PinoLogger(this.pino.child(scrub(bindings) as object));
  }
}

/** Structured logger. Secrets are redacted by path and scrubbed by pattern; both are tested. */
export function createLogger(options: LoggerOptions): Logger {
  const config = {
    level: options.level,
    base: options.base ?? {},
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  };
  return new PinoLogger(
    options.destination === undefined ? pino(config) : pino(config, options.destination),
  );
}
