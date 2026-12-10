import { describe, expect, it } from "vitest";

import { NodeApiKeyMinter } from "./node-api-key-minter";

describe("NodeApiKeyMinter", () => {
  const minter = new NodeApiKeyMinter();

  it("mints a prefixed secret whose stored hash matches and whose last4 is its tail", () => {
    const key = minter.mint();
    expect(key.secret).toMatch(/^mk_live_[A-Za-z0-9]{32}$/);
    expect(key.last4).toBe(key.secret.slice(-4));
    expect(key.keyHash).toBe(minter.hash(key.secret));
    expect(key.keyHash).not.toContain(key.secret);
  });

  it("never repeats a secret", () => {
    const secrets = new Set(Array.from({ length: 200 }, () => minter.mint().secret));
    expect(secrets.size).toBe(200);
  });
});
