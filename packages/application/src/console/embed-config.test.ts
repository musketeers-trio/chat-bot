import type { CompanyRecord, UserRecord } from "@chatbot/ports";
import { FakeClock, InMemoryConsoleStore, fakePasswordHasher } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import {
  embedAppearanceOfCompany,
  embedConfigOfCompany,
  getEmbedConfig,
  normalizeOrigin,
  originAllowedFor,
  saveEmbedConfig,
} from "./embed-config";
import type { Actor, ConsoleDeps } from "./types";

const ACME = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";

const company = (id: string, over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  id,
  name: id === ACME ? "Acme" : "Other",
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

const actor = (companyId = ACME): Actor => ({ userId: "u1", role: "company", companyId });
const staff: Actor = { userId: "s1", role: "super" };

async function setup(local = false) {
  let n = 0;
  const store = new InMemoryConsoleStore();
  await store.saveCompany(company(ACME));
  await store.saveCompany(company(OTHER));
  const clock = new FakeClock();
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
    allowLocalOrigins: local,
  };
  return { deps, store, clock };
}

const save = (deps: ConsoleDeps, a: Actor, over: Record<string, unknown> = {}) =>
  saveEmbedConfig(deps, a, {
    theme: "dark",
    greeting: "Hola",
    allowedOrigins: ["https://app.acme.co"],
    ...over,
  });

describe("normalizeOrigin", () => {
  it.each([
    ["https://app.acme.co", "https://app.acme.co"],
    ["https://App.Acme.co/", "https://app.acme.co"],
    ["https://acme.co:8443", "https://acme.co:8443"],
    ["https://acme.co:443", "https://acme.co"],
    ["HTTPS://ACME.CO", "https://acme.co"],
  ])("accepts %s as %s", (raw, expected) => {
    expect(normalizeOrigin(raw, false)).toBe(expected);
  });

  it.each([
    "https://*.acme.co",
    "*",
    "https://acme.co/path",
    "https://acme.co/?q=1",
    "https://acme.co/#x",
    "https://user:pw@acme.co",
    "http://acme.co",
    "ftp://acme.co",
    "javascript:alert(1)",
    "acme.co",
    "https://localhost",
    "https://127.0.0.1",
    "https://10.0.0.1",
    "https://intranet",
    "https://acme.co:0",
    "https://acme.co:65536",
    "https://acme.co:80a",
    "https://acme.co.",
    "https://-acme.co",
    "https://ac me.co",
    "https://münchen.de",
    "",
    " https://acme.co",
    "https://acme.co\n",
  ])("rejects %j", (raw) => {
    expect(normalizeOrigin(raw, false)).toBeUndefined();
  });

  it("accepts http for localhost and 127.0.0.1 only when local origins are allowed", () => {
    expect(normalizeOrigin("http://localhost:3002", true)).toBe("http://localhost:3002");
    expect(normalizeOrigin("http://127.0.0.1:8000", true)).toBe("http://127.0.0.1:8000");
    expect(normalizeOrigin("http://localhost:3002", false)).toBeUndefined();
    expect(normalizeOrigin("http://acme.co", true)).toBeUndefined();
  });
});

describe("saveEmbedConfig and getEmbedConfig", () => {
  it("has a safe default before anything is saved", async () => {
    const { deps } = await setup();
    const result = await getEmbedConfig(deps, actor());
    expect(result).toMatchObject({
      ok: true,
      value: { companyId: ACME, theme: "auto", greeting: "", allowedOrigins: [], updatedAt: 0 },
    });
  });

  it("stores the normalized configuration, drops duplicates and writes one audit line", async () => {
    const { deps, store, clock } = await setup();
    const result = await save(deps, actor(), {
      allowedOrigins: ["https://App.acme.co/", "https://app.acme.co", "https://acme.co:8443"],
    });
    expect(result).toMatchObject({
      ok: true,
      value: {
        companyId: ACME,
        theme: "dark",
        greeting: "Hola",
        allowedOrigins: ["https://app.acme.co", "https://acme.co:8443"],
        updatedAt: clock.now(),
      },
    });
    expect(await store.getEmbedConfig(ACME)).toMatchObject({ theme: "dark" });
    const log = await store.listLog(10);
    expect(log).toHaveLength(1);
    expect(log[0]?.text).toContain("Acme");
    expect(log[0]?.text).not.toContain("app.acme.co");
  });

  it("replaces the whole configuration, so an empty list switches the chat off", async () => {
    const { deps } = await setup();
    await save(deps, actor());
    await save(deps, actor(), { allowedOrigins: [] });
    expect(await getEmbedConfig(deps, actor())).toMatchObject({
      ok: true,
      value: { allowedOrigins: [] },
    });
  });

  it.each([
    ["theme", { theme: "neon" }],
    ["theme", { theme: 1 }],
    ["greeting", { greeting: "x".repeat(281) }],
    ["greeting", { greeting: "a\u0000b" }],
    ["greeting", { greeting: 7 }],
    ["allowed_origins", { allowedOrigins: "https://acme.co" }],
    ["allowed_origins", { allowedOrigins: ["https://*.acme.co"] }],
    ["allowed_origins", { allowedOrigins: [7] }],
    [
      "allowed_origins",
      { allowedOrigins: Array.from({ length: 21 }, (_, i) => `https://h${String(i)}.acme.co`) },
    ],
  ])("refuses an invalid %s and stores nothing", async (field, over) => {
    const { deps, store } = await setup();
    const result = await save(deps, actor(), over);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED", details: { fields: [field] } },
    });
    expect(await store.getEmbedConfig(ACME)).toBeUndefined();
    expect(await store.listLog(10)).toHaveLength(0);
  });

  it("accepts local http origins only in development", async () => {
    const dev = await setup(true);
    expect(
      await save(dev.deps, actor(), { allowedOrigins: ["http://localhost:3002"] }),
    ).toMatchObject({
      ok: true,
    });
    const prod = await setup(false);
    expect(
      await save(prod.deps, actor(), { allowedOrigins: ["http://localhost:3002"] }),
    ).toMatchObject({
      ok: false,
    });
  });

  it("is only for the signed-in company: platform staff and unknown companies get 404", async () => {
    const { deps } = await setup();
    expect(await save(deps, staff)).toMatchObject({
      ok: false,
      error: { code: "RESOURCE_NOT_FOUND" },
    });
    expect(await getEmbedConfig(deps, staff)).toMatchObject({
      ok: false,
      error: { code: "RESOURCE_NOT_FOUND" },
    });
    expect(await save(deps, actor("00000000-0000-4000-8000-0000000000ff"))).toMatchObject({
      ok: false,
      error: { code: "RESOURCE_NOT_FOUND" },
    });
  });

  it("refuses a company that is not active, and never touches another company's data", async () => {
    const { deps, store } = await setup();
    await store.saveCompany(company(OTHER, { status: "suspended" }));
    expect(await save(deps, actor(OTHER))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
    await save(deps, actor());
    expect(await store.getEmbedConfig(OTHER)).toBeUndefined();
  });
});

describe("what the iframe page and the CORS check read", () => {
  it("gives the page only the public fields of an approved company", async () => {
    const { deps } = await setup();
    await save(deps, actor());
    expect(await embedConfigOfCompany(deps, ACME)).toMatchObject({
      ok: true,
      value: { theme: "dark", greeting: "Hola", allowedOrigins: ["https://app.acme.co"] },
    });
  });

  it("answers 404 for an unknown, malformed or not approved company", async () => {
    const { deps, store } = await setup();
    await store.saveCompany(company(OTHER, { status: "pending" }));
    for (const id of [OTHER, "00000000-0000-4000-8000-0000000000ff", "nope"]) {
      expect(await embedConfigOfCompany(deps, id)).toMatchObject({
        ok: false,
        error: { code: "RESOURCE_NOT_FOUND" },
      });
    }
  });

  it("allows an origin only for the company that lists it", async () => {
    const { deps } = await setup();
    await save(deps, actor());
    await save(deps, actor(OTHER), { allowedOrigins: ["https://other.example"] });
    expect(await originAllowedFor(deps, ACME, "https://app.acme.co")).toBe(true);
    expect(await originAllowedFor(deps, ACME, "https://other.example")).toBe(false);
    expect(await originAllowedFor(deps, OTHER, "https://app.acme.co")).toBe(false);
    expect(await originAllowedFor(deps, ACME, "https://APP.acme.co")).toBe(false);
    expect(
      await originAllowedFor(deps, "00000000-0000-4000-8000-0000000000ff", "https://app.acme.co"),
    ).toBe(false);
  });
});

describe("the look the company chose in its profile", () => {
  const ADMIN = "00000000-0000-4000-8000-0000000000a1";
  const MEMBER = "00000000-0000-4000-8000-0000000000a2";
  const account = (id: string, email: string, over: Partial<UserRecord> = {}): UserRecord => ({
    id,
    email,
    passwordHash: "hash",
    role: "company",
    companyId: ACME,
    createdAt: 1_000,
    ...over,
  });
  const studio = {
    name: "Musk",
    userName: "Ana Gómez",
    accent: "#e11d48",
    header: "solid",
    costume: "dino",
    season: "off",
    tone: "calmado",
    subtitle: "Pregúntame lo que quieras",
    starters: ["¿Qué ofrecen?", "Quiero una cotización"],
    voiceId: "voice-1",
    wakeWord: true,
    prefs: { sound: true },
    theme: "dark",
  };

  it("reads the look from the account that registered the company, and nothing private", async () => {
    const { deps, store } = await setup();
    await store.createUser(account(ADMIN, "ana@acme.co"));
    await store.saveSettings(ADMIN, studio);
    expect(await embedAppearanceOfCompany(deps, ACME)).toEqual({
      ok: true,
      value: {
        name: "Musk",
        accent: "#e11d48",
        header: "solid",
        costume: "dino",
        season: "off",
        tone: "calmado",
        subtitle: "Pregúntame lo que quieras",
        starters: ["¿Qué ofrecen?", "Quiero una cotización"],
      },
    });
    // The person's own name, voice, wake word and preferences never leave the account.
    expect(JSON.stringify(await embedAppearanceOfCompany(deps, ACME))).not.toMatch(
      /Ana|voice|wake|sound|userName/,
    );
  });

  it.each([
    ["an accent that could carry style code", { accent: "red;}body{display:none" }, "accent"],
    ["an accent that is not a six-digit hex", { accent: "#fff" }, "accent"],
    ["a costume with path characters", { costume: "../secret" }, "costume"],
    ["a header that is not text", { header: 5 }, "header"],
    ["a name over 40 characters", { name: "x".repeat(41) }, "name"],
    ["a subtitle with a control character", { subtitle: "hola\u0000" }, "subtitle"],
    ["a subtitle over 280 characters", { subtitle: "x".repeat(281) }, "subtitle"],
    ["starters that are not a list", { starters: "¿Qué ofrecen?" }, "starters"],
    ["more than six starters", { starters: ["a", "b", "c", "d", "e", "f", "g"] }, "starters"],
    ["a starter over 80 characters", { starters: ["x".repeat(81)] }, "starters"],
    ["a starter that is not text", { starters: ["ok", 3] }, "starters"],
  ])("leaves out %s and keeps the rest", async (_name, bad, field) => {
    const { deps, store } = await setup();
    await store.createUser(account(ADMIN, "ana@acme.co"));
    await store.saveSettings(ADMIN, { ...studio, ...bad });
    const result = await embedAppearanceOfCompany(deps, ACME);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value).not.toHaveProperty(field);
    // No row above spoils the tone, so it is the proof that the rest of the look is kept.
    expect(result.value).toHaveProperty("tone", "calmado");
  });

  it("is empty until the company has saved a look", async () => {
    const { deps, store } = await setup();
    expect(await embedAppearanceOfCompany(deps, ACME)).toEqual({ ok: true, value: {} });
    await store.createUser(account(ADMIN, "ana@acme.co"));
    expect(await embedAppearanceOfCompany(deps, ACME)).toEqual({ ok: true, value: {} });
  });

  it("uses the earliest active account of the company when the registering one is disabled or gone", async () => {
    const { deps, store } = await setup();
    await store.createUser(account(ADMIN, "ana@acme.co", { disabledAt: 5_000 }));
    await store.createUser(account(MEMBER, "leo@acme.co", { createdAt: 2_000 }));
    await store.saveSettings(ADMIN, { ...studio, costume: "dino" });
    await store.saveSettings(MEMBER, { ...studio, costume: "mago" });
    expect(await embedAppearanceOfCompany(deps, ACME)).toMatchObject({
      ok: true,
      value: { costume: "mago" },
    });
  });

  it("never reads an account of another company, even one with the registering email", async () => {
    const { deps, store } = await setup();
    await store.createUser(account(ADMIN, "ana@acme.co", { companyId: OTHER }));
    await store.saveSettings(ADMIN, studio);
    expect(await embedAppearanceOfCompany(deps, ACME)).toEqual({ ok: true, value: {} });
  });

  it("answers 404 for an unknown, malformed or not approved company", async () => {
    const { deps, store } = await setup();
    await store.saveCompany(company(OTHER, { status: "pending" }));
    for (const id of [OTHER, "00000000-0000-4000-8000-0000000000ff", "nope"]) {
      expect(await embedAppearanceOfCompany(deps, id)).toMatchObject({
        ok: false,
        error: { code: "RESOURCE_NOT_FOUND" },
      });
    }
  });
});
