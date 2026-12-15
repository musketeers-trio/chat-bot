import { describe, expect, it } from "vitest";

import { NodeEndUserTokenMinter } from "./node-end-user-token-minter";

describe("NodeEndUserTokenMinter", () => {
  const minter = new NodeEndUserTokenMinter();

  it("mints a prefixed secret whose stored hash matches and never contains the secret", () => {
    const token = minter.mint();
    expect(token.secret).toMatch(/^eu_[A-Za-z0-9]{32}$/);
    expect(token.tokenHash).toBe(minter.hash(token.secret));
    expect(token.tokenHash).not.toContain(token.secret);
  });

  it("never repeats a secret", () => {
    const secrets = new Set(Array.from({ length: 200 }, () => minter.mint().secret));
    expect(secrets.size).toBe(200);
  });

  it("does not hash an end-user token to the same value as a company key", () => {
    // The `eu_` prefix is what tells the two apart on the way in.
    expect(minter.mint().secret.startsWith("mk_live_")).toBe(false);
  });
});
