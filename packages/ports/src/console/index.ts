// Accounts and console data: users, companies, platform API keys, the activity log and each
// user's settings. These are platform-level records, not tenant rows (no tenant_id, no RLS).

import type { JsonObject, Run } from "@chatbot/domain";

import type { ProviderName } from "./providers";

export type UserRole = "super" | "company";
export type CompanyStatus = "pending" | "approved" | "rejected" | "suspended";

export interface Limits {
  readonly rpm: number;
  readonly monthlyTokens: number;
}

export interface Rules {
  readonly onlyMyBusiness: boolean;
  readonly noPrices: boolean;
  readonly handoff: boolean;
  readonly hidePersonalData: boolean;
  readonly extra: string;
}

/** The provider the company chose. Only the last four characters of its key are ever kept here. */
export interface ByokSummary {
  readonly provider: ProviderName;
  readonly model: string;
  readonly last4: string;
  readonly updatedAt: number;
}

export interface CompanyRecord {
  readonly id: string;
  readonly name: string;
  readonly domain: string;
  readonly adminEmail: string;
  readonly status: CompanyStatus;
  readonly createdAt: number;
  readonly decidedAt?: number;
  readonly reason?: string;
  /** What the company has not seen yet after a decision. */
  readonly notice?: "approved" | "reactivated";
  /** Ceiling set by the platform; the company can only choose lower values. */
  readonly cap: Limits;
  readonly limits: Limits;
  readonly rules: Rules;
  readonly byok: ByokSummary | null;
  /** How the company gives the assistant its tools. Absent means `api`. */
  readonly skillSource?: SkillSource;
}

/**
 * `api`: skills the company registers by hand (webhook or HTTP). `mcp`: tools read from its MCP
 * servers. A company uses one way or the other, never both.
 */
export type SkillSource = "api" | "mcp";

export interface UserRecord {
  readonly id: string;
  readonly email: string;
  readonly passwordHash: string;
  readonly role: UserRole;
  /** Absent for the platform team. */
  readonly companyId?: string;
  readonly createdAt: number;
  /** Set when the platform team turned the account off. It cannot sign in or call the API. */
  readonly disabledAt?: number;
}

export interface ApiKeyRecord {
  readonly id: string;
  readonly companyId: string;
  readonly label: string;
  readonly prefix: string;
  readonly last4: string;
  /** SHA-256 of the secret. The secret itself is shown once and never stored. */
  readonly keyHash: string;
  readonly createdAt: number;
  readonly createdBy: UserRole;
  readonly revokedAt?: number;
  /** The company's systems may call the API with it. Absent means on. */
  readonly apiEnabled?: boolean;
  /**
   * The platform may send it as the access token to the company's MCP servers linked to it.
   * Needs a sealed copy of the secret (see `getKeySecret`). Absent means off.
   */
  readonly mcpEnabled?: boolean;
  /** The app the key belongs to. Never changes. Absent only for keys made before apps existed. */
  readonly appId?: string;
}

/**
 * One of the company's own apps connected to the platform. It has its own keys and skills;
 * apps of a company never share skills. Platform-level like `api_keys`: keyed by company.
 */
export interface AppRecord {
  readonly id: string;
  readonly companyId: string;
  readonly name: string;
  readonly createdAt: number;
  readonly config: AppConfig;
}

/**
 * What the company set up for one app in the console. Anything missing follows what the company
 * already has (its provider, its rules, all its knowledge sources).
 */
export interface AppConfig {
  /** The provider that answers for this app, with the company's own key. `null`: none chosen. */
  readonly ai?: ProviderName | null;
  /** Whether the app uses each piece. */
  readonly know?: boolean;
  readonly rules?: boolean;
  readonly skills?: boolean;
  /** This app's own rules. */
  readonly rulesSet?: Rules;
  /** Ids of the knowledge sources this app uses. */
  readonly sources?: readonly string[];
  /** Where the person placed the nodes on the canvas. Opaque to the platform. */
  readonly layout?: JsonObject;
}

/** What the company says about a person. Only the company's signed backend call sets it. */
export type EndUserAttributes = Readonly<Record<string, string | number | boolean>>;

/**
 * A short-lived credential for one of a company's own users (ADR 0010, 0011). It stands for that
 * person only. Not the company's own credential for its API (`end_user.token`).
 */
export interface EndUserTokenRecord {
  readonly id: string;
  readonly companyId: string;
  /** The company's own id for the person. */
  readonly externalId: string;
  /** Reserved so a guest token can join later without a rewrite. Only `identified` exists. */
  readonly kind: "identified";
  readonly attributes: EndUserAttributes;
  /** SHA-256 of the secret. The secret itself is shown once and never stored. */
  readonly tokenHash: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly revokedAt?: number;
}

export interface MintedEndUserToken {
  /** Shown once to the company's backend. Never stored. */
  readonly secret: string;
  readonly tokenHash: string;
}

/** Randomness and hashing for end-user tokens (the application layer may not use either). */
export interface EndUserTokenMinter {
  mint(): MintedEndUserToken;
  hash(secret: string): string;
}

export type EmbedTheme = "light" | "dark" | "auto";

/**
 * How a company's embedded chat looks and where it may be shown (ADR 0011, points 8 and 10).
 * Platform-level like `api_keys`: keyed by company, no tenant column.
 */
export interface EmbedConfigRecord {
  readonly companyId: string;
  readonly theme: EmbedTheme;
  /** First line the chat shows. Empty for none. */
  readonly greeting: string;
  /** Normalized `scheme://host[:port]` origins that may frame the chat and call the person's routes. */
  readonly allowedOrigins: readonly string[];
  readonly updatedAt: number;
}

export interface LogRecord {
  readonly id: string;
  readonly at: number;
  readonly text: string;
}

export interface ConsoleStore {
  /** Creates the company and its admin user in one transaction. */
  createCompanyAccount(
    company: CompanyRecord,
    user: UserRecord,
  ): Promise<"created" | "email_taken">;
  /** For the platform team (no company). */
  createUser(user: UserRecord): Promise<"created" | "email_taken">;
  /** Case-insensitive. */
  findUserByEmail(email: string): Promise<UserRecord | undefined>;
  findUserById(id: string): Promise<UserRecord | undefined>;
  /** Every account, newest first. */
  listUsers(): Promise<readonly UserRecord[]>;
  /** Changes the password hash and the disabled flag of an existing account. */
  updateUser(user: UserRecord): Promise<void>;

  listCompanies(): Promise<readonly CompanyRecord[]>;
  getCompany(id: string): Promise<CompanyRecord | undefined>;
  /** Replaces the stored company with the given one. */
  saveCompany(company: CompanyRecord): Promise<void>;

  listKeys(companyId?: string): Promise<readonly ApiKeyRecord[]>;
  getKey(id: string): Promise<ApiKeyRecord | undefined>;
  /** Upsert. On an existing key the app stays as it was: a key never moves to another app. */
  saveKey(key: ApiKeyRecord): Promise<void>;
  /** Lookup by the hash of a presented secret. Revoked keys are returned too. */
  findKeyByHash(keyHash: string): Promise<ApiKeyRecord | undefined>;
  /**
   * The key's secret, sealed with the key id as owner (see `SecretBox`), kept apart from the key
   * so it never travels with it. Only for sending it to the company's own MCP servers.
   */
  getKeySecret(keyId: string): Promise<string | undefined>;
  /** Pass `null` to remove it. */
  saveKeySecret(keyId: string, sealed: string | null): Promise<void>;

  /** The company's apps, newest first. */
  listApps(companyId: string): Promise<readonly AppRecord[]>;
  /** `undefined` for an app of another company. */
  getApp(companyId: string, id: string): Promise<AppRecord | undefined>;
  /** Upsert. On an existing app only the name and the configuration change. */
  saveApp(app: AppRecord): Promise<void>;

  saveEndUserToken(token: EndUserTokenRecord): Promise<void>;
  /** Lookup by the hash of a presented secret. Expired and revoked tokens are returned too. */
  findEndUserTokenByHash(tokenHash: string): Promise<EndUserTokenRecord | undefined>;
  /** Revokes every token of that person in that company. Other people and companies are untouched. */
  revokeEndUserTokens(companyId: string, externalId: string, at: number): Promise<void>;

  getEmbedConfig(companyId: string): Promise<EmbedConfigRecord | undefined>;
  /** Replaces the company's configuration as a whole. */
  saveEmbedConfig(config: EmbedConfigRecord): Promise<void>;
  /**
   * Whether an APPROVED company lists exactly this origin (no case folding, no wildcard). Used where
   * the company is not known yet (a CORS preflight, a rejected token).
   */
  isEmbedOriginListed(origin: string): Promise<boolean>;

  /** Append-only. */
  appendLog(entry: LogRecord): Promise<void>;
  /** Newest first. */
  listLog(limit: number): Promise<readonly LogRecord[]>;

  /**
   * The company's provider key, already encrypted (see `SecretBox`). Kept apart from the company
   * record so it can never travel with it. `undefined` when none is stored.
   */
  getByokSecret(companyId: string): Promise<string | undefined>;
  /** Pass `null` to remove it. */
  saveByokSecret(companyId: string, sealed: string | null): Promise<void>;

  getSettings(userId: string): Promise<Record<string, unknown> | undefined>;
  saveSettings(userId: string, settings: Record<string, unknown>): Promise<void>;
}

/** One-way password hashing. Implementations must compare in constant time. */
export interface PasswordHasher {
  hash(plain: string): Promise<string>;
  verify(plain: string, stored: string): Promise<boolean>;
}

export interface MintedApiKey {
  /** Shown once to whoever asked for the key. Never stored. */
  readonly secret: string;
  readonly prefix: string;
  readonly last4: string;
  /** SHA-256 of the secret, the only form that is kept. */
  readonly keyHash: string;
}

/** Randomness and hashing for platform API keys (the application layer may not use either). */
export interface ApiKeyMinter {
  mint(): MintedApiKey;
  hash(secret: string): string;
}

/**
 * Encrypts a secret so it can be stored. `aad` ties the ciphertext to its owner (the company id):
 * a blob copied to another row does not open. `open` throws when the blob was changed, was sealed
 * for another owner, or came from another key.
 */
export interface SecretBox {
  seal(plaintext: string, aad: string): string;
  open(sealed: string, aad: string): string;
}

/**
 * Which company a run belongs to. A thread opened by a console user belongs to that user's
 * company (`viaConsole`). A thread opened with a company API key lives in a tenant that *is* the
 * company. A thread with neither (the original MVP chat) belongs to no company.
 */
export type CompanyOfRun = (run: Run) => Promise<RunOwner | undefined>;

export interface RunOwner {
  readonly companyId: string;
  readonly viaConsole: boolean;
  /** The company's app the thread was opened for. Absent: what the company has as a whole. */
  readonly appId?: string;
}

export * from "./providers";
