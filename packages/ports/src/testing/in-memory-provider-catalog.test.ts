import { InMemoryProviderCatalog } from "./in-memory-provider-catalog";
import { providerCatalogContract } from "./provider-catalog.contract";

providerCatalogContract("InMemoryProviderCatalog", () =>
  Promise.resolve({ catalog: new InMemoryProviderCatalog(), close: () => undefined }),
);
