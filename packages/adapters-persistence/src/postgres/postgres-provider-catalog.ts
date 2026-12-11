import type { ProviderCatalog, ProviderInfo, ProviderName } from "@chatbot/ports";

import type { SqlPool } from "./sql";

interface Row {
  provider: ProviderName;
  label: string;
  supported: boolean;
  model_id: string | null;
}

/** The providers and models from `llm_providers` and `llm_models`, in the stored display order. */
export class PostgresProviderCatalog implements ProviderCatalog {
  constructor(private readonly pool: SqlPool) {}

  async list(): Promise<readonly ProviderInfo[]> {
    const { rows } = await this.pool.query<Row>(
      `SELECT p.provider, p.label, p.supported, m.model_id
         FROM llm_providers p
         LEFT JOIN llm_models m ON m.provider = p.provider
        ORDER BY p.position, p.provider, m.position, m.model_id`,
    );
    const byProvider = new Map<ProviderName, { info: ProviderInfo; models: string[] }>();
    for (const row of rows) {
      let entry = byProvider.get(row.provider);
      if (entry === undefined) {
        const models: string[] = [];
        entry = {
          models,
          info: { provider: row.provider, label: row.label, supported: row.supported, models },
        };
        byProvider.set(row.provider, entry);
      }
      if (row.model_id !== null) entry.models.push(row.model_id);
    }
    return [...byProvider.values()].map((e) => e.info);
  }
}
