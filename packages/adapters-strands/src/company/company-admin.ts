import type { JsonValue } from "@chatbot/domain";

import { PostgresStorage } from "../storage/postgres-storage";
import type { SqlPool } from "../storage/sql";
import { companyMemoryStore, STATE_PREFIX } from "./company-tools";

const STATE_KEY = /^[a-z0-9_.-]{1,64}$/i;

function assertKey(key: string): void {
  if (!STATE_KEY.test(key)) throw new Error(`Invalid company state key: ${key}`);
}

/**
 * The company's own side (its console): the only writer of the company-wide state and of the
 * shared memory. It acts as `company`, the one actor row-level security lets write those rows.
 * An end user's agent is given no handle to this class.
 */
export class CompanyAdmin {
  private readonly storage: PostgresStorage;
  private readonly memory: ReturnType<typeof companyMemoryStore>;

  constructor(pool: SqlPool, tenantId: string, options: { readonly role?: string } = {}) {
    this.storage = new PostgresStorage(
      pool,
      { tenantId, actor: { kind: "company" }, space: "company" },
      options.role === undefined ? {} : { role: options.role },
    );
    this.memory = companyMemoryStore(this.storage, true);
  }

  async setState(key: string, value: JsonValue): Promise<void> {
    assertKey(key);
    await this.storage.write(
      `${STATE_PREFIX}${key}`,
      new TextEncoder().encode(JSON.stringify(value)),
    );
  }

  async removeState(key: string): Promise<void> {
    assertKey(key);
    await this.storage.delete(`${STATE_PREFIX}${key}`);
  }

  async addMemory(text: string): Promise<void> {
    await this.memory.add(text);
  }
}
