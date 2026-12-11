import { afterEach, describe, expect, it } from "vitest";

import type { ProviderCatalog } from "../console";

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
      const google = list.find((p) => p.provider === "google");
      expect(google).toEqual({
        provider: "google",
        label: "Google",
        supported: true,
        models: [
          "gemini-2.5-flash",
          "gemini-3.5-flash",
          "gemini-3.8-flash",
          "gemini-3.1-pro-preview",
        ],
      });
    });

    it("keeps every provider's models apart", async () => {
      const list = await (await open()).list();
      expect(list.find((p) => p.provider === "openai")?.models).toEqual(["gpt-5", "gpt-5-mini"]);
      expect(list.find((p) => p.provider === "anthropic")?.models).toEqual([
        "claude-sonnet-5-5",
        "claude-haiku-5-5",
      ]);
    });

    it("flags what can answer today", async () => {
      const list = await (await open()).list();
      expect(list.filter((p) => p.supported).map((p) => p.provider)).toEqual(["google"]);
    });
  });
}
