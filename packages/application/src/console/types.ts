import type { DomainError, Result } from "@chatbot/domain";
import type {
  ApiKeyMinter,
  Clock,
  ConsoleStore,
  IdGenerator,
  PasswordHasher,
  SecretBox,
  UserRole,
} from "@chatbot/ports";

export interface ConsoleDeps {
  readonly store: ConsoleStore;
  readonly hasher: PasswordHasher;
  readonly minter: ApiKeyMinter;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Encrypts the companies' provider keys. Without it, saving one is refused (never stored plain). */
  readonly secrets?: SecretBox;
}

/** Who is acting, already authenticated by the transport. */
export interface Actor {
  readonly userId: string;
  readonly role: UserRole;
  readonly companyId?: string;
}

export type Outcome<T> = Promise<Result<T, DomainError>>;
