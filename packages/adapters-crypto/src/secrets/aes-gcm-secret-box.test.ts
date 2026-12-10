import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { AesGcmSecretBox } from "./aes-gcm-secret-box";

const key = () => randomBytes(32).toString("base64");

describe("AesGcmSecretBox", () => {
  const box = new AesGcmSecretBox(key());

  it("opens what it sealed, and never stores the secret in the clear", () => {
    const sealed = box.seal("AIza-super-secret-key-9f2c", "company-1");
    expect(sealed).not.toContain("AIza");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(box.open(sealed, "company-1")).toBe("AIza-super-secret-key-9f2c");
  });

  it("seals the same secret differently every time (fresh nonce)", () => {
    expect(box.seal("same", "c")).not.toBe(box.seal("same", "c"));
  });

  it("refuses to open for another owner: a blob copied to a different company is useless", () => {
    const sealed = box.seal("secret-value", "company-1");
    expect(() => box.open(sealed, "company-2")).toThrow();
  });

  it("refuses a tampered blob, a different key and unknown formats", () => {
    const sealed = box.seal("secret-value", "c");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => box.open(parts.join("."), "c")).toThrow();
    expect(() => new AesGcmSecretBox(key()).open(sealed, "c")).toThrow();
    for (const bad of ["", "plain", "v2.a.b.c", "v1.a.b"])
      expect(() => box.open(bad, "c")).toThrow();
  });

  it("handles unicode and long secrets", () => {
    const secret = "clave-ñandú-🔑-" + "x".repeat(400);
    expect(box.open(box.seal(secret, "c"), "c")).toBe(secret);
  });

  it("rejects a key that is not 32 bytes", () => {
    expect(() => new AesGcmSecretBox("")).toThrow();
    expect(() => new AesGcmSecretBox(randomBytes(16).toString("base64"))).toThrow();
    expect(() => new AesGcmSecretBox(randomBytes(64).toString("base64"))).toThrow();
  });
});
