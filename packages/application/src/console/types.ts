import type { DomainError, Result } from "@chatbot/domain";
import type {
  ApiKeyMinter,
  ClientEventLog,
  Clock,
  ConsoleStore,
  EndUserTokenMinter,
  IdGenerator,
  McpServerRegistry,
  McpToolLister,
  PasswordHasher,
  Persistence,
  ProviderCatalog,
  ProviderProbe,
  SecretBox,
  SigningSecretGenerator,
  SkillInvoker,
  SkillRegistry,
  UserRole,
} from "@chatbot/ports";

/** What the skills use cases need besides the console's own dependencies. */
export interface SkillDeps {
  readonly registry: SkillRegistry;
  readonly secretGenerator: SigningSecretGenerator;
  readonly invoker: SkillInvoker;
  /**
   * DEVELOPMENT ONLY. Accept `http://` and local addresses (`localhost`) as a skill's URL, to
   * try one against a server on this machine. Must match the egress client's `allowLocal`.
   */
  readonly allowLocalUrls?: boolean;
  /** The companies' MCP servers. Without it (or `mcpTools`) the MCP routes are unavailable. */
  readonly mcpServers?: McpServerRegistry;
  /** Reads a server's tools through the egress client. */
  readonly mcpTools?: McpToolLister;
}

export interface ConsoleDeps {
  readonly store: ConsoleStore;
  readonly hasher: PasswordHasher;
  readonly minter: ApiKeyMinter;
  /** Mints the tokens of a company's own users. Without it the mint route is unavailable. */
  readonly endUserMinter?: EndUserTokenMinter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Encrypts the companies' provider keys. Without it, saving one is refused (never stored plain). */
  readonly secrets?: SecretBox;
  /** The providers and models, from the database. Without it the built-in list is used. */
  readonly providers?: ProviderCatalog;
  /** Makes the test call for `testByok`. Without it the connection test is unavailable. */
  readonly probe?: ProviderProbe;
  /** The skills registry and its helpers. Without it the skills routes are unavailable. */
  readonly skills?: SkillDeps;
  /**
   * DEVELOPMENT ONLY. Accept `http://localhost` and `http://127.0.0.1` as an allowed embed origin,
   * to try the widget on this machine. Same switch as `skills.allowLocalUrls`.
   */
  readonly allowLocalOrigins?: boolean;
  /** The activity log to read. Without it the activity route is unavailable. */
  readonly activityLog?: ClientEventLog;
  /** Reads the text of a message the activity log points at. Without it no text is shown. */
  readonly persistence?: Persistence;
}

/** Who is acting, already authenticated by the transport. */
export interface Actor {
  readonly userId: string;
  readonly role: UserRole;
  readonly companyId?: string;
}

export type Outcome<T> = Promise<Result<T, DomainError>>;
