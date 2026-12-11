import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { NodeDigest } from "./node-digest";

describe("NodeDigest", () => {
  it("gives the standard SHA-256 in lower-case hex", () => {
    const digest = new NodeDigest();
    expect(digest.sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(digest.sha256Hex("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("reads the text as UTF-8", () => {
    // "ñ" is the two bytes C3 B1, not one Latin-1 byte.
    const expected = createHash("sha256")
      .update(Buffer.from([0xc3, 0xb1]))
      .digest("hex");
    expect(new NodeDigest().sha256Hex("ñ")).toBe(expected);
  });
});
