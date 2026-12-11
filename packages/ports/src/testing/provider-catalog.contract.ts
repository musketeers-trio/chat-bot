import { afterEach, describe, expect, it } from "vitest";

import { DEFAULT_PROVIDER_CATALOG, type ProviderCatalog } from "../console";

export interface ProviderCatalogHarness {
  readonly catalog: ProviderCatalog;
  close(): Promise<void> | void;
}

/** Behaviour every `ProviderCatalog` must have. Each starts from a fresh, seeded database. */
export function providerCatalogContract(
  name: string,
  create: () => Promise<ProviderCatalogHarness>,
): void {
  describe(`ProviderCatalog contract: ${name}`, () => {
    let harness: ProviderCatalogHarness | undefined;
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });
    const open = async () => (harness = await create()).catalog;

    it("lists the providers in display order, each with its own models in order", async () => {
      const list = await (await open()).list();
      expect(list.map((p) => p.provider)).toEqual(["anthropic", "google", "openai"]);
      // A new database is the built-in catalog: the migrations and the code say the same thing.
      expect(list).toEqual(DEFAULT_PROVIDER_CATALOG);
    });

    it("keeps every provider's models apart and never removes a model", async () => {
      const list = await (await open()).list();
      expect(list.find((p) => p.provider === "openai")?.models).toEqual(["gpt-5", "gpt-5-mini"]);
      const google = list.find((p) => p.provider === "google")?.models ?? [];
      // The retired-for-new-accounts models are still listed: older accounts use them.
      expect(google).toEqual(expect.arrayContaining(["gemini-2.5-flash", "gemini-2.5-pro"]));
      expect(google.length).toBeGreaterThan(8);
      expect(list.find((p) => p.provider === "anthropic")?.models).not.toContain(
        "gemini-3.5-flash",
      );
    });

    it("flags what can answer today", async () => {
      const list = await (await open()).list();
      expect(list.filter((p) => p.supported).map((p) => p.provider)).toEqual(["google"]);
    });
  });
}
