import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

import type { PasswordHasher } from "@chatbot/ports";

// OWASP minimum for scrypt: N=2^17, r=8, p=1 (needs ~128 MiB). Raise N, never lower it.
const N = 131_072;
const R = 8;
const P = 1;
const KEY_LENGTH = 32;
const MAX_MEMORY = 256 * 1024 * 1024;
const SEPARATOR = String.fromCharCode(36);

const derive = (plain: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    scrypt(
      plain.normalize("NFKC"),
      salt,
      KEY_LENGTH,
      { N: n, r, p, maxmem: MAX_MEMORY },
      (error, key) => {
        if (error === null) resolve(key);
        else reject(error);
      },
    );
  });

/**
 * scrypt with a random salt per password. The stored form carries its own parameters
 * (scheme, N, r, p, salt, hash, joined by a dollar sign), so the cost can be raised later
 * without breaking old hashes.
 */
export class ScryptPasswordHasher implements PasswordHasher {
  async hash(plain: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await derive(plain, salt, N, R, P);
    return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join(SEPARATOR);
  }

  async verify(plain: string, stored: string): Promise<boolean> {
    const [scheme, n, r, p, salt, hash] = stored.split(SEPARATOR);
    if (scheme !== "scrypt" || salt === undefined || hash === undefined) return false;
    const params = [Number(n), Number(r), Number(p)];
    if (!params.every((v) => Number.isInteger(v) && v > 0)) return false;
    const expected = Buffer.from(hash, "base64");
    if (expected.length !== KEY_LENGTH) return false;
    try {
      const [pn = N, pr = R, pp = P] = params;
      const actual = await derive(plain, Buffer.from(salt, "base64"), pn, pr, pp);
      return timingSafeEqual(actual, expected);
    } catch {
      return false;
    }
  }
}
