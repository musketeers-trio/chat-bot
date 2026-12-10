import { describe, expect, it } from "vitest";

import { ScryptPasswordHasher } from "./scrypt-password-hasher";

const join = (...parts: string[]): string => parts.join(String.fromCharCode(36));

describe("ScryptPasswordHasher", () => {
  const hasher = new ScryptPasswordHasher();

  it("verifies the right password and rejects a wrong one", async () => {
    const stored = await hasher.hash("correct horse battery");
    expect(stored).not.toContain("correct horse battery");
    expect(await hasher.verify("correct horse battery", stored)).toBe(true);
    expect(await hasher.verify("correct horse batter", stored)).toBe(false);
  });

  it("salts every hash, so the same password never stores the same value", async () => {
    expect(await hasher.hash("same-password")).not.toBe(await hasher.hash("same-password"));
  });

  it("rejects malformed or foreign stored values instead of throwing", async () => {
    const malformed = [
      "",
      "plain",
      join("bcrypt", "x", "y"),
      join("scrypt", "1", "2"),
      join("scrypt", "x", "8", "1", "AAAA", "AAAA"),
      join("scrypt", "131072", "8", "1", "AAAA", "AA=="),
    ];
    for (const stored of malformed) {
      expect(await hasher.verify("whatever", stored)).toBe(false);
    }
  });
});
