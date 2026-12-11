import type { DomainError, Result } from "@chatbot/domain";
import type { SkillDeps } from "./skills";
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
  /** The skills registry and its helpers. Without it the skills routes are unavailable. */
  readonly skills?: SkillDeps;
}

/** Who is acting, already authenticated by the transport. */
export interface Actor {
  readonly userId: string;
  readonly role: UserRole;
  readonly companyId?: string;
}

export type Outcome<T> = Promise<Result<T, DomainError>>;
