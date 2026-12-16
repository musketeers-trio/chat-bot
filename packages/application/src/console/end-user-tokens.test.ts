import type { CompanyRecord, EndUserTokenMinter } from "@chatbot/ports";
import { FakeClock, InMemoryConsoleStore, fakePasswordHasher } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { END_USER_TOKEN_TTL_MS, mintEndUserToken } from "./end-user-tokens";
import type { ConsoleDeps } from "./types";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";

/** Not a real hash, and it never contains the secret as a substring. */
const hashOf = (secret: string): string => `h:${Array.from(secret).reverse().join("")}`;

const company = (over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  id: COMPANY,
  name: "Acme",
  domain: "acme.co",
  adminEmail: "ana@acme.co",
  status: "approved",
  createdAt: 1_000,
  cap: { rpm: 300, monthlyTokens: 2_000_000 },
  limits: { rpm: 60, monthlyTokens: 500_000 },
  rules: {
    onlyMyBusiness: false,
    noPrices: false,
    handoff: false,
    hidePersonalData: false,
    extra: "",
  },
  byok: null,
  ...over,
});

async function setup(over: Partial<CompanyRecord> = {}) {
  let n = 0;
  const store = new InMemoryConsoleStore();
  await store.saveCompany(company(over));
  const clock = new FakeClock();
  const endUserMinter: EndUserTokenMinter = {
    mint: () => {
      n += 1;
      return { secret: `eu_secret${String(n)}`, tokenHash: hashOf(`eu_secret${String(n)}`) };
    },
    hash: hashOf,
  };
  const deps: ConsoleDeps = {
    store,
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        throw new Error("unused");
      },
      hash: (s) => s,
    },
    clock,
    ids: { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` },
    endUserMinter,
  };
  return { deps, store, clock };
}

describe("mintEndUserToken", () => {
  it("mints a token bound to the company and the person, valid for 15 minutes, storing only its hash", async () => {
    const { deps, store, clock } = await setup();
    const result = await mintEndUserToken(deps, {
      companyId: COMPANY,
      externalId: "cust-42",
      attributes: { plan: "pro", seats: 3, vip: true },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.token).toMatch(/^eu_/);
    expect(result.value.expiresAt).toBe(clock.now() + END_USER_TOKEN_TTL_MS);
    expect(END_USER_TOKEN_TTL_MS).toBe(15 * 60 * 1000);
    const stored = await store.findEndUserTokenByHash(hashOf(result.value.token));
    expect(stored).toMatchObject({
      companyId: COMPANY,
      externalId: "cust-42",
      kind: "identified",
      attributes: { plan: "pro", seats: 3, vip: true },
      expiresAt: clock.now() + END_USER_TOKEN_TTL_MS,
    });
    expect(JSON.stringify(stored)).not.toContain(result.value.token);
  });

  it("accepts a whole-number id like the existing end_user.id and keeps it as text", async () => {
    const { deps, store } = await setup();
    const result = await mintEndUserToken(deps, { companyId: COMPANY, externalId: 42 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect((await store.findEndUserTokenByHash(hashOf(result.value.token)))?.externalId).toBe("42");
  });

  it("writes one audit line naming the company and never the person or the token", async () => {
    const { deps, store } = await setup();
    const result = await mintEndUserToken(deps, { companyId: COMPANY, externalId: "cust-42" });
    if (!result.ok) throw new Error("expected ok");
    const log = await store.listLog(10);
    expect(log).toHaveLength(1);
    expect(log[0]?.text).toContain("Acme");
    expect(log[0]?.text).not.toContain("cust-42");
    expect(log[0]?.text).not.toContain(result.value.token);
  });

  it.each([
    ["a missing id", undefined, "end_user.external_id"],
    ["an empty id", "", "end_user.external_id"],
    ["an id over 128 characters", "x".repeat(129), "end_user.external_id"],
    ["an object as id", { a: 1 }, "end_user.external_id"],
    ["a negative number as id", -1, "end_user.external_id"],
  ])("refuses %s naming the field, and stores nothing", async (_name, externalId, field) => {
    const { deps, store } = await setup();
    const result = await mintEndUserToken(deps, { companyId: COMPANY, externalId });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("VALIDATION_FAILED");
    expect(result.error.details).toEqual({ fields: [field] });
    expect(await store.listLog(10)).toEqual([]);
  });

  it.each([
    ["a non-object", "plan=pro"],
    ["an array", ["a"]],
    [
      "more than 16 entries",
      Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`k${String(i)}`, "v"])),
    ],
    ["a key over 64 characters", { ["k".repeat(65)]: "v" }],
    ["an empty key", { "": "v" }],
    ["a text over 256 characters", { plan: "x".repeat(257) }],
    ["a nested object", { plan: { name: "pro" } }],
    ["a number that is not finite", { seats: Number.POSITIVE_INFINITY }],
    ["null", { plan: null }],
  ])("refuses attributes with %s", async (_name, attributes) => {
    const { deps } = await setup();
    const result = await mintEndUserToken(deps, {
      companyId: COMPANY,
      externalId: "u",
      attributes,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.details).toEqual({ fields: ["end_user.attributes"] });
  });

  it("treats absent attributes as none", async () => {
    const { deps, store } = await setup();
    const result = await mintEndUserToken(deps, { companyId: COMPANY, externalId: "u" });
    if (!result.ok) throw new Error("expected ok");
    expect((await store.findEndUserTokenByHash(hashOf(result.value.token)))?.attributes).toEqual(
      {},
    );
  });

  it.each(["pending", "rejected", "suspended"] as const)(
    "does not mint for a company that is %s",
    async (status) => {
      const { deps } = await setup({ status });
      const result = await mintEndUserToken(deps, { companyId: COMPANY, externalId: "u" });
      expect(result.ok).toBe(false);
    },
  );

  it("does not mint for a company that does not exist", async () => {
    const { deps } = await setup();
    const result = await mintEndUserToken(deps, {
      companyId: "00000000-0000-4000-8000-0000000000c9",
      externalId: "u",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("is unavailable when the server has no token minter", async () => {
    const { deps } = await setup();
    const { endUserMinter, ...without } = deps;
    expect(endUserMinter).toBeDefined();
    const result = await mintEndUserToken(without, { companyId: COMPANY, externalId: "u" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("INTERNAL_ERROR");
  });
});
