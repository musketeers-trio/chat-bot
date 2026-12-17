import type {
  ApiKeyRecord,
  AppRecord,
  CompanyRecord,
  ConsoleStore,
  EmbedConfigRecord,
  EndUserTokenRecord,
  LogRecord,
  PasswordHasher,
  UserRecord,
} from "../console";

/** Plain-object store for tests. Not a security reference. */
export class InMemoryConsoleStore implements ConsoleStore {
  private readonly users = new Map<string, UserRecord>();
  private readonly companies = new Map<string, CompanyRecord>();
  private readonly keys = new Map<string, ApiKeyRecord>();
  private readonly endUserTokens = new Map<string, EndUserTokenRecord>();
  private readonly log: LogRecord[] = [];
  private readonly settings = new Map<string, Record<string, unknown>>();
  private readonly byokSecrets = new Map<string, string>();
  private readonly embedConfigs = new Map<string, EmbedConfigRecord>();
  private readonly keySecrets = new Map<string, string>();
  private readonly apps = new Map<string, AppRecord>();

  private emailTaken(email: string): boolean {
    const wanted = email.toLowerCase();
    return [...this.users.values()].some((u) => u.email.toLowerCase() === wanted);
  }

  createCompanyAccount(
    company: CompanyRecord,
    user: UserRecord,
  ): Promise<"created" | "email_taken"> {
    if (this.emailTaken(user.email)) return Promise.resolve("email_taken");
    this.companies.set(company.id, company);
    this.users.set(user.id, user);
    return Promise.resolve("created");
  }

  createUser(user: UserRecord): Promise<"created" | "email_taken"> {
    if (this.emailTaken(user.email)) return Promise.resolve("email_taken");
    this.users.set(user.id, user);
    return Promise.resolve("created");
  }

  findUserByEmail(email: string): Promise<UserRecord | undefined> {
    const wanted = email.toLowerCase();
    return Promise.resolve([...this.users.values()].find((u) => u.email.toLowerCase() === wanted));
  }

  findUserById(id: string): Promise<UserRecord | undefined> {
    return Promise.resolve(this.users.get(id));
  }

  listUsers(): Promise<readonly UserRecord[]> {
    return Promise.resolve([...this.users.values()].sort((a, b) => b.createdAt - a.createdAt));
  }

  updateUser(user: UserRecord): Promise<void> {
    if (this.users.has(user.id)) this.users.set(user.id, user);
    return Promise.resolve();
  }

  listCompanies(): Promise<readonly CompanyRecord[]> {
    return Promise.resolve([...this.companies.values()].sort((a, b) => b.createdAt - a.createdAt));
  }

  getCompany(id: string): Promise<CompanyRecord | undefined> {
    return Promise.resolve(this.companies.get(id));
  }

  saveCompany(company: CompanyRecord): Promise<void> {
    this.companies.set(company.id, company);
    return Promise.resolve();
  }

  listKeys(companyId?: string): Promise<readonly ApiKeyRecord[]> {
    return Promise.resolve(
      [...this.keys.values()]
        .filter((k) => companyId === undefined || k.companyId === companyId)
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  }

  getKey(id: string): Promise<ApiKeyRecord | undefined> {
    return Promise.resolve(this.keys.get(id));
  }

  saveKey(key: ApiKeyRecord): Promise<void> {
    // A key never moves to another app: on an existing key the stored app wins.
    const current = this.keys.get(key.id);
    if (current === undefined) {
      this.keys.set(key.id, key);
    } else {
      this.keys.set(key.id, {
        ...without(key, "appId"),
        ...(current.appId === undefined ? {} : { appId: current.appId }),
      });
    }
    return Promise.resolve();
  }

  listApps(companyId: string): Promise<readonly AppRecord[]> {
    return Promise.resolve(
      [...this.apps.values()]
        .filter((a) => a.companyId === companyId)
        .sort((a, b) => b.createdAt - a.createdAt),
    );
  }

  getApp(companyId: string, id: string): Promise<AppRecord | undefined> {
    const app = this.apps.get(id);
    return Promise.resolve(app?.companyId === companyId ? app : undefined);
  }

  saveApp(app: AppRecord): Promise<void> {
    const current = this.apps.get(app.id);
    // Like the database: an app of another company with that id is left as it is.
    if (current !== undefined && current.companyId !== app.companyId) return Promise.resolve();
    this.apps.set(
      app.id,
      current === undefined ? app : { ...current, name: app.name, config: app.config },
    );
    return Promise.resolve();
  }

  findKeyByHash(keyHash: string): Promise<ApiKeyRecord | undefined> {
    return Promise.resolve([...this.keys.values()].find((k) => k.keyHash === keyHash));
  }

  saveEndUserToken(token: EndUserTokenRecord): Promise<void> {
    this.endUserTokens.set(token.id, token);
    return Promise.resolve();
  }

  findEndUserTokenByHash(tokenHash: string): Promise<EndUserTokenRecord | undefined> {
    return Promise.resolve([...this.endUserTokens.values()].find((t) => t.tokenHash === tokenHash));
  }

  revokeEndUserTokens(companyId: string, externalId: string, at: number): Promise<void> {
    for (const token of this.endUserTokens.values()) {
      if (token.companyId === companyId && token.externalId === externalId) {
        this.endUserTokens.set(token.id, { ...token, revokedAt: at });
      }
    }
    return Promise.resolve();
  }

  getEmbedConfig(companyId: string): Promise<EmbedConfigRecord | undefined> {
    return Promise.resolve(this.embedConfigs.get(companyId));
  }

  saveEmbedConfig(config: EmbedConfigRecord): Promise<void> {
    this.embedConfigs.set(config.companyId, config);
    return Promise.resolve();
  }

  isEmbedOriginListed(origin: string): Promise<boolean> {
    for (const config of this.embedConfigs.values()) {
      if (this.companies.get(config.companyId)?.status !== "approved") continue;
      if (config.allowedOrigins.includes(origin)) return Promise.resolve(true);
    }
    return Promise.resolve(false);
  }

  appendLog(entry: LogRecord): Promise<void> {
    this.log.push(entry);
    return Promise.resolve();
  }

  listLog(limit: number): Promise<readonly LogRecord[]> {
    return Promise.resolve([...this.log].sort((a, b) => b.at - a.at).slice(0, limit));
  }

  getKeySecret(keyId: string): Promise<string | undefined> {
    return Promise.resolve(this.keySecrets.get(keyId));
  }

  saveKeySecret(keyId: string, sealed: string | null): Promise<void> {
    if (sealed === null) this.keySecrets.delete(keyId);
    else this.keySecrets.set(keyId, sealed);
    return Promise.resolve();
  }

  getByokSecret(companyId: string): Promise<string | undefined> {
    return Promise.resolve(this.byokSecrets.get(companyId));
  }

  saveByokSecret(companyId: string, sealed: string | null): Promise<void> {
    if (sealed === null) this.byokSecrets.delete(companyId);
    else this.byokSecrets.set(companyId, sealed);
    return Promise.resolve();
  }

  getSettings(userId: string): Promise<Record<string, unknown> | undefined> {
    return Promise.resolve(this.settings.get(userId));
  }

  saveSettings(userId: string, settings: Record<string, unknown>): Promise<void> {
    this.settings.set(userId, settings);
    return Promise.resolve();
  }
}

/** Deterministic, NOT a real hash: tests only. */
export const fakePasswordHasher: PasswordHasher = {
  hash: (plain) => Promise.resolve(`fake$${plain}`),
  verify: (plain, stored) => Promise.resolve(stored === `fake$${plain}`),
};

/** A copy without one optional field (records are readonly, so the field cannot be deleted in place). */
function without<T extends object, K extends keyof T>(record: T, field: K): Omit<T, K> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== String(field)),
  ) as Omit<T, K>;
}
