import { createHash, randomBytes } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const LENGTH = 32;
// 62 symbols: reject bytes >= 248 so every symbol is equally likely (248 = 62 * 4).
const LIMIT = 248;

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

/** 32 random letters and digits, every symbol equally likely. */
export function randomToken(): string {
  let out = "";
  while (out.length < LENGTH) {
    for (const byte of randomBytes(LENGTH)) {
      if (byte < LIMIT && out.length < LENGTH) out += ALPHABET.charAt(byte % ALPHABET.length);
    }
  }
  return out;
}
