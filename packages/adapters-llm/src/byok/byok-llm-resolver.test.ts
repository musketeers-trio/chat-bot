import { asBotVersionId, asConversationId, asRunId, asTenantId, type Run } from "@chatbot/domain";
import type { CompanyOfRun, CompanyRecord, LlmProvider, SecretBox } from "@chatbot/ports";
import { InMemoryConsoleStore } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { createByokResolver } from "./byok-llm-resolver";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";
const USER = "00000000-0000-4000-8000-0000000000a1";
const MVP_TENANT = asTenantId("00000000-0000-4000-8000-000000000001");
const CONV = asConversationId("00000000-0000-4000-8000-0000000000d1");

const platform: LlmProvider = {
  id: "platform",
  capabilities: () => ({ contextWindowTokens: 1, maxOutputTokens: 1, parallelToolCalls: false }),
  // eslint-disable-next-line require-yield -- never called in these tests
  stream: async function* () {
    await Promise.resolve();
  },
};

const box: SecretBox = {
  seal: (plain, aad) => `sealed:${aad}:${plain.split("").reverse().join("")}`,
  open: (sealed, aad) => {
    const [, owner, body] = sealed.split(":");
    if (owner !== aad) throw new Error("wrong owner");
    return (body ?? "").split("").reverse().join("");
  },
};

const company = (over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  id: COMPANY,
  name: "Acme",
  domain: "acme.co",
  adminEmail: "ana@acme.co",
  status: "approved",
  createdAt: 1,
  cap: { rpm: 1, monthlyTokens: 1 },
  limits: { rpm: 1, monthlyTokens: 1 },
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

const runIn = (tenantId: string): Run => ({
  id: asRunId("00000000-0000-4000-8000-0000000000e1"),
  tenantId: asTenantId(tenantId),
  conversationId: CONV,
  botVersionId: asBotVersionId("00000000-0000-4000-8000-000000000002"),
  status: "queued",
  triggerItemId: "t" as never,
  cancelRequested: false,
  createdAt: 1 as never,
});

/** `api`: a thread opened with the company's key. `console`: opened by its user. `none`: nobody's. */
async function setup(opts: {
  who: "api" | "console" | "none";
  byok?: CompanyRecord["byok"];
  sealedKey?: string;
  secrets?: boolean;
  /** The provider the thread's app chose (`null`: none). Absent: the thread has no app. */
  appAi?: "google" | "openai" | null;
}) {
  const store = new InMemoryConsoleStore();
  await store.createCompanyAccount(company({ byok: opts.byok ?? null }), {
    id: USER,
    email: "ana@acme.co",
    passwordHash: "h",
    role: "company",
    companyId: COMPANY,
    createdAt: 1,
  });
  if (opts.sealedKey !== undefined)
    await store.saveByokSecret(COMPANY, box.seal(opts.sealedKey, COMPANY));
  const APP = "00000000-0000-4000-8000-0000000000d1";
  if (opts.appAi !== undefined)
    await store.saveApp({
      id: APP,
      companyId: COMPANY,
      name: "Tienda",
      createdAt: 1,
      config: { ai: opts.appAi },
    });
  const companyOf: CompanyOfRun = () =>
    Promise.resolve(
      opts.who === "none"
        ? undefined
        : {
            companyId: COMPANY,
            viaConsole: opts.who === "console",
            ...(opts.appAi === undefined ? {} : { appId: APP }),
          },
    );
  const resolve = createByokResolver({
    store,
    companyOf,
    ...(opts.secrets === false ? {} : { secrets: box }),
    platform,
  });
  return { resolve, store, run: runIn(opts.who === "api" ? COMPANY : MVP_TENANT) };
}

const google = {
  provider: "google" as const,
  model: "gemini-3-flash",
  last4: "9f2c",
  updatedAt: 1,
};

describe("createByokResolver", () => {
  it("in a thread of an app, uses the company's key when the app chose that provider or none", async () => {
    for (const appAi of ["google", null] as const) {
      const { resolve, run } = await setup({
        who: "api",
        byok: google,
        sealedKey: "AIza-company-key",
        appAi,
      });
      const r = await resolve(run);
      expect(r.ok && [r.value.llm.id, r.value.model]).toEqual(["gemini", "gemini-3-flash"]);
    }
  });

  it("refuses, naming both, when the app chose a provider the company has not connected", async () => {
    for (const who of ["api", "console"] as const) {
      const { resolve, run } = await setup({
        who,
        byok: google,
        sealedKey: "AIza-company-key",
        appAi: "openai",
      });
      const r = await resolve(run);
      expect(!r.ok && [r.error.code, r.error.message]).toEqual([
        "LLM_NOT_CONFIGURED",
        "This app uses openai, but the company's connected provider is google. Connect openai or choose google for the app.",
      ]);
    }
  });

  it("uses the company's own Google key and model for a thread opened with its API key", async () => {
    const { resolve, run } = await setup({
      who: "api",
      byok: google,
      sealedKey: "AIza-company-key",
    });
    const r = await resolve(run);
    expect(r.ok && r.value.llm.id).toBe("gemini");
    expect(r.ok && r.value.model).toBe("gemini-3-flash");
  });

  it("uses the company's key for a thread opened by one of its console users", async () => {
    const { resolve, run } = await setup({
      who: "console",
      byok: google,
      sealedKey: "AIza-company-key",
    });
    const r = await resolve(run);
    expect(r.ok && [r.value.llm.id, r.value.model]).toEqual(["gemini", "gemini-3-flash"]);
  });

  it("never falls back to the platform provider for an API-key thread without a connected provider", async () => {
    const { resolve, run } = await setup({ who: "api" });
    const r = await resolve(run);
    expect(!r.ok && r.error).toMatchObject({ code: "LLM_NOT_CONFIGURED", fault: "tenant" });
  });

  it("asks to enter the key again when only the summary exists (no stored key)", async () => {
    const { resolve, run } = await setup({ who: "api", byok: google });
    const r = await resolve(run);
    expect(!r.ok && r.error.code).toBe("LLM_NOT_CONFIGURED");
    expect(!r.ok && r.error.message).toContain("enter it again");
  });

  it("lets a company try the assistant in its own console with the platform provider when it has no key", async () => {
    const { resolve, run } = await setup({ who: "console" });
    const r = await resolve(run);
    expect(r.ok && r.value.llm).toBe(platform);
    expect(r.ok && r.value.model).toBeUndefined();
  });

  it("uses the platform provider for the legacy chat that belongs to no company", async () => {
    const { resolve, run } = await setup({ who: "none" });
    const r = await resolve(run);
    expect(r.ok && r.value.llm).toBe(platform);
  });

  it("refuses a provider that has no adapter yet, naming it", async () => {
    const { resolve, run } = await setup({
      who: "api",
      byok: { ...google, provider: "anthropic" },
      sealedKey: "sk-ant-key",
    });
    const r = await resolve(run);
    expect(!r.ok && r.error.code).toBe("LLM_NOT_CONFIGURED");
    expect(!r.ok && r.error.message).toContain("anthropic");
  });

  it("is a platform error, not a tenant one, when the server cannot open stored keys", async () => {
    const noBox = await setup({
      who: "api",
      byok: google,
      sealedKey: "AIza-key",
      secrets: false,
    });
    const a = await noBox.resolve(noBox.run);
    expect(!a.ok && a.error).toMatchObject({ code: "INTERNAL_ERROR", fault: "platform" });

    // A blob sealed for another company does not open here: also the platform's fault, not the tenant's.
    const { resolve, store, run } = await setup({
      who: "api",
      byok: google,
      sealedKey: "AIza-key",
    });
    await store.saveByokSecret(COMPANY, box.seal("AIza-key", "some-other-company"));
    const wrongOwner = await resolve(run);
    expect(!wrongOwner.ok && wrongOwner.error).toMatchObject({
      code: "INTERNAL_ERROR",
      fault: "platform",
    });
  });
});
