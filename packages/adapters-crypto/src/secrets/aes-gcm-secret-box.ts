import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { SecretBox } from "@chatbot/ports";

const VERSION = "v1";
const KEY_BYTES = 32;
const IV_BYTES = 12; // 96-bit nonce, as GCM expects
const TAG_BYTES = 16;
const SEPARATOR = String.fromCharCode(46);

/**
 * AES-256-GCM with a fresh random nonce for every secret. The stored text is
 * `v1.<iv>.<tag>.<ciphertext>` (base64url), so the format can change without breaking old rows.
 * `aad` is authenticated but not stored: opening with another owner fails.
 */
export class AesGcmSecretBox implements SecretBox {
  private readonly key: Buffer;

  /** @param base64Key 32 random bytes, base64. */
  constructor(base64Key: string) {
    this.key = Buffer.from(base64Key, "base64");
    if (this.key.length !== KEY_BYTES) {
      throw new Error("The secrets key must be 32 bytes, base64 encoded");
    }
  }

  seal(plaintext: string, aad: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(aad, "utf8"));
    const data = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return [VERSION, ...[iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url"))].join(
      SEPARATOR,
    );
  }

  open(sealed: string, aad: string): string {
    const [version, iv, tag, data] = sealed.split(SEPARATOR);
    if (version !== VERSION || iv === undefined || tag === undefined || data === undefined) {
      throw new Error("The sealed secret is not in a known format");
    }
    const tagBytes = Buffer.from(tag, "base64url");
    if (tagBytes.length !== TAG_BYTES)
      throw new Error("The sealed secret is not in a known format");
    const decipher = createDecipheriv("aes-256-gcm", this.key, Buffer.from(iv, "base64url"));
    decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tagBytes);
    // `final` throws when the data, the owner or the key do not match.
    return Buffer.concat([
      decipher.update(Buffer.from(data, "base64url")),
      decipher.final(),
    ]).toString("utf8");
  }
}
