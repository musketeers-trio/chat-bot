import { createHash, randomBytes } from "node:crypto";

import type { ApiKeyMinter, MintedApiKey } from "@chatbot/ports";

const PREFIX = "mk_live_";
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 32;
// 62 symbols: reject bytes >= 248 so every symbol is equally likely (248 = 62 * 4).
const LIMIT = 248;

const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

function randomToken(): string {
  let out = "";
  while (out.length < LENGTH) {
    for (const byte of randomBytes(LENGTH)) {
      if (byte < LIMIT && out.length < LENGTH) out += ALPHABET.charAt(byte % ALPHABET.length);
    }
  }
  return out;
}

export class NodeApiKeyMinter implements ApiKeyMinter {
  mint(): MintedApiKey {
    const secret = PREFIX + randomToken();
    return { secret, prefix: PREFIX, last4: secret.slice(-4), keyHash: sha256(secret) };
  }

  hash(secret: string): string {
    return sha256(secret);
  }
}
