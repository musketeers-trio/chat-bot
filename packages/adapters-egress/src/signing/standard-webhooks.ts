import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import type { SigningSecretGenerator, WebhookSigner } from "@chatbot/ports";

const PREFIX = "whsec_";

/** The HMAC key: the base64 part of a `whsec_` secret, or the raw text for any other secret. */
function keyOf(secret: string): Buffer {
  return secret.startsWith(PREFIX)
    ? Buffer.from(secret.slice(PREFIX.length), "base64")
    : Buffer.from(secret, "utf8");
}

const signatureFor = (
  secret: string,
  id: string,
  timestampSeconds: number,
  payload: string,
): string =>
  createHmac("sha256", keyOf(secret))
    .update(`${id}.${String(timestampSeconds)}.${payload}`)
    .digest("base64");

/**
 * Standard Webhooks (https://www.standardwebhooks.com): HMAC-SHA256 over `id.timestamp.payload`.
 * The receiver rebuilds it with the same secret and rejects an old timestamp.
 */
export class StandardWebhookSigner implements WebhookSigner {
  sign(input: {
    readonly secret: string;
    readonly id: string;
    readonly timestampSeconds: number;
    readonly payload: string;
  }): Readonly<Record<string, string>> {
    return {
      "webhook-id": input.id,
      "webhook-timestamp": String(input.timestampSeconds),
      "webhook-signature": `v1,${signatureFor(input.secret, input.id, input.timestampSeconds, input.payload)}`,
    };
  }
}

/**
 * The receiving side, for tests and as the reference the customer docs copy. Accepts any of
 * several space-separated `v1,<signature>` values (secret rotation) and refuses a timestamp
 * older (or newer) than the tolerance. Compares in constant time.
 */
export function verifyWebhook(input: {
  readonly secret: string;
  readonly headers: Readonly<Record<string, string | undefined>>;
  readonly payload: string;
  readonly nowSeconds: number;
  readonly toleranceSeconds?: number;
}): boolean {
  const id = input.headers["webhook-id"];
  const timestamp = input.headers["webhook-timestamp"];
  const signature = input.headers["webhook-signature"];
  if (id === undefined || timestamp === undefined || signature === undefined) return false;
  const seconds = Number(timestamp);
  if (!Number.isInteger(seconds)) return false;
  if (Math.abs(input.nowSeconds - seconds) > (input.toleranceSeconds ?? 300)) return false;
  const expected = Buffer.from(signatureFor(input.secret, id, seconds, input.payload));
  return signature.split(" ").some((candidate) => {
    const [version, value] = candidate.split(",");
    if (version !== "v1" || value === undefined) return false;
    const given = Buffer.from(value);
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

/** 32 random bytes, as the spec asks (24 to 64). */
export class NodeSigningSecretGenerator implements SigningSecretGenerator {
  generate(): string {
    return `${PREFIX}${randomBytes(32).toString("base64")}`;
  }
}
