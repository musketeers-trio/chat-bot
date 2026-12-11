import { describe, expect, it } from "vitest";

import {
  NodeSigningSecretGenerator,
  StandardWebhookSigner,
  verifyWebhook,
} from "./standard-webhooks";

const secret = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;
const payload = '{"call_id":"c1","arguments":{"city":"Cali"}}';
const now = 1_800_000_000;
const signer = new StandardWebhookSigner();
const sign = (over: { id?: string; ts?: number; body?: string; key?: string } = {}) =>
  signer.sign({
    secret: over.key ?? secret,
    id: over.id ?? "msg_1",
    timestampSeconds: over.ts ?? now,
    payload: over.body ?? payload,
  });

describe("Standard Webhooks signing", () => {
  it("produces the three headers, and the receiving side accepts them", () => {
    const headers = sign();
    expect(headers["webhook-id"]).toBe("msg_1");
    expect(headers["webhook-timestamp"]).toBe(String(now));
    expect(headers["webhook-signature"]).toMatch(/^v1,[A-Za-z0-9+/]+=*$/);
    expect(verifyWebhook({ secret, headers, payload, nowSeconds: now })).toBe(true);
  });

  it("matches the algorithm a customer would implement from the docs", async () => {
    const { createHmac } = await import("node:crypto");
    const key = Buffer.from(secret.slice("whsec_".length), "base64");
    const expected = createHmac("sha256", key)
      .update(`msg_1.${String(now)}.${payload}`)
      .digest("base64");
    expect(sign()["webhook-signature"]).toBe(`v1,${expected}`);
  });

  it("is rejected when the body, the id, the timestamp or the secret change", () => {
    const headers = sign();
    expect(verifyWebhook({ secret, headers, payload: payload + " ", nowSeconds: now })).toBe(false);
    expect(
      verifyWebhook({
        secret,
        headers: { ...headers, "webhook-id": "msg_2" },
        payload,
        nowSeconds: now,
      }),
    ).toBe(false);
    expect(
      verifyWebhook({
        secret,
        headers: { ...headers, "webhook-timestamp": String(now + 1) },
        payload,
        nowSeconds: now,
      }),
    ).toBe(false);
    expect(
      verifyWebhook({
        secret: `whsec_${Buffer.alloc(32, 6).toString("base64")}`,
        headers,
        payload,
        nowSeconds: now,
      }),
    ).toBe(false);
  });

  it("refuses an old or future timestamp (5 minutes), and missing or malformed headers", () => {
    const headers = sign();
    expect(verifyWebhook({ secret, headers, payload, nowSeconds: now + 299 })).toBe(true);
    expect(verifyWebhook({ secret, headers, payload, nowSeconds: now + 301 })).toBe(false);
    expect(verifyWebhook({ secret, headers, payload, nowSeconds: now - 301 })).toBe(false);
    expect(verifyWebhook({ secret, headers: {}, payload, nowSeconds: now })).toBe(false);
    expect(
      verifyWebhook({
        secret,
        headers: { ...headers, "webhook-signature": "v2,abc" },
        payload,
        nowSeconds: now,
      }),
    ).toBe(false);
    expect(
      verifyWebhook({
        secret,
        headers: { ...headers, "webhook-timestamp": "soon" },
        payload,
        nowSeconds: now,
      }),
    ).toBe(false);
  });

  it("accepts any of several signatures, so a secret can be rotated", () => {
    const old = `whsec_${Buffer.alloc(32, 1).toString("base64")}`;
    const rotated = {
      ...sign(),
      "webhook-signature": `${sign({ key: old })["webhook-signature"] ?? ""} ${sign()["webhook-signature"] ?? ""}`,
    };
    expect(verifyWebhook({ secret, headers: rotated, payload, nowSeconds: now })).toBe(true);
    expect(verifyWebhook({ secret: old, headers: rotated, payload, nowSeconds: now })).toBe(true);
  });

  it("generates whsec_ secrets of 32 random bytes, never the same twice", () => {
    const generator = new NodeSigningSecretGenerator();
    const a = generator.generate();
    expect(a).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(Buffer.from(a.slice(6), "base64")).toHaveLength(32);
    expect(generator.generate()).not.toBe(a);
  });
});
