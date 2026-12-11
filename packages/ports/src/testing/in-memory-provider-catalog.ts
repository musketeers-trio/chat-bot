import { DEFAULT_PROVIDER_CATALOG, type ProviderCatalog, type ProviderInfo } from "../console";

/** A plain list for tests. Starts with the same providers a new database is seeded with. */
export class InMemoryProviderCatalog implements ProviderCatalog {
  constructor(private readonly providers: readonly ProviderInfo[] = DEFAULT_PROVIDER_CATALOG) {}

  list(): Promise<readonly ProviderInfo[]> {
    return Promise.resolve(this.providers);
  }
}
