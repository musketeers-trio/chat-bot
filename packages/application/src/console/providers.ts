import { err, ok } from "@chatbot/domain";
import { DEFAULT_PROVIDER_CATALOG, type ProviderInfo, type ProviderName } from "@chatbot/ports";

import { invalid } from "./guards";
import type { ConsoleDeps, Outcome } from "./types";

/**
 * The providers a company may connect and their models, from the catalog in the database. With
 * no catalog configured the built-in list is used: configuration only adds, never leaves a hole.
 */
export async function providerCatalog(deps: ConsoleDeps): Promise<readonly ProviderInfo[]> {
  return deps.providers === undefined ? DEFAULT_PROVIDER_CATALOG : deps.providers.list();
}

/** The list, or only one provider's entry (so a screen can fill the model list once one is picked). */
export async function listProviders(
  deps: ConsoleDeps,
  only?: string,
): Outcome<readonly ProviderInfo[]> {
  const all = await providerCatalog(deps);
  if (only === undefined) return ok(all);
  const match = all.filter((p) => p.provider === only);
  return match.length === 0 ? err(invalid("Unknown provider", "provider")) : ok(match);
}

export const isKnownProvider = (
  catalog: readonly ProviderInfo[],
  provider: string,
): provider is ProviderName => catalog.some((p) => p.provider === provider);
