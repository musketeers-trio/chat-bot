import { domainError, err, ok, type DomainError, type Result } from "@chatbot/domain";
import type { CompanyRecord, UserRecord } from "@chatbot/ports";

import { invalid } from "./guards";
import type { ConsoleDeps, Outcome } from "./types";

export const DEFAULT_CAP = { rpm: 300, monthlyTokens: 2_000_000 } as const;
export const DEFAULT_LIMITS = { rpm: 60, monthlyTokens: 500_000 } as const;
const NO_RULES = {
  onlyMyBusiness: false,
  noPrices: false,
  handoff: false,
  hidePersonalData: false,
  extra: "",
} as const;

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const MAX_EMAIL = 254;
// scrypt cost grows with input size: cap it so a huge password cannot be used to burn CPU.
export const MAX_PASSWORD = 128;
export const MIN_PASSWORD = 8;

export interface Account {
  readonly user: UserRecord;
  readonly company?: CompanyRecord;
}

export interface RegisterCommand {
  readonly company: string;
  readonly email: string;
  readonly password: string;
}

const badCredentials = (): DomainError =>
  domainError("UNAUTHENTICATED", "Correo o contraseña incorrectos.", "tenant");

export function validateEmail(email: string): Result<string, DomainError> {
  const value = email.trim();
  return value.length <= MAX_EMAIL && EMAIL.test(value)
    ? ok(value)
    : err(invalid("The email is not valid", "email"));
}

export function validatePassword(password: string): Result<string, DomainError> {
  return password.length >= MIN_PASSWORD && password.length <= MAX_PASSWORD
    ? ok(password)
    : err(
        invalid(
          `The password needs ${String(MIN_PASSWORD)} to ${String(MAX_PASSWORD)} characters`,
          "password",
        ),
      );
}

/** Creates the company (pending review) and its admin user together. */
export async function registerCompany(
  deps: ConsoleDeps,
  command: RegisterCommand,
): Outcome<Account> {
  const email = validateEmail(command.email);
  if (!email.ok) return email;
  const password = validatePassword(command.password);
  if (!password.ok) return password;
  const name = command.company.trim();
  if (name.length < 2 || name.length > 80)
    return err(invalid("The company name needs 2 to 80 characters", "company"));

  const now = deps.clock.now();
  const company: CompanyRecord = {
    id: deps.ids.next(),
    name,
    domain: (email.value.split("@")[1] ?? "").toLowerCase(),
    adminEmail: email.value,
    status: "pending",
    createdAt: now,
    cap: { ...DEFAULT_CAP },
    limits: { ...DEFAULT_LIMITS },
    rules: { ...NO_RULES },
    byok: null,
  };
  const user: UserRecord = {
    id: deps.ids.next(),
    email: email.value,
    passwordHash: await deps.hasher.hash(password.value),
    role: "company",
    companyId: company.id,
    createdAt: now,
  };
  if ((await deps.store.createCompanyAccount(company, user)) === "email_taken") {
    return err(domainError("CONFLICT", "Ese correo ya tiene una cuenta. Inicia sesión.", "tenant"));
  }
  // User-facing text for the platform team's console.
  await deps.store.appendLog({ id: deps.ids.next(), at: now, text: `${name} pidió acceso` });
  return ok({ user, company });
}

/**
 * Checks credentials. A wrong password and an unknown email answer the same, and both pay for
 * one hash, so neither the message nor the timing says which emails exist.
 */
export async function login(
  deps: ConsoleDeps,
  command: { readonly email: string; readonly password: string },
): Outcome<Account> {
  const email = command.email.trim();
  const password = command.password.slice(0, MAX_PASSWORD + 1);
  const user = email.length <= MAX_EMAIL ? await deps.store.findUserByEmail(email) : undefined;
  if (user === undefined || password.length > MAX_PASSWORD) {
    await deps.hasher.hash(password);
    return err(badCredentials());
  }
  if (!(await deps.hasher.verify(password, user.passwordHash))) return err(badCredentials());
  // A turned-off account answers like a wrong password: it does not say the account exists.
  if (user.disabledAt !== undefined) return err(badCredentials());
  const company =
    user.companyId === undefined ? undefined : await deps.store.getCompany(user.companyId);
  return ok(company === undefined ? { user } : { user, company });
}

/** Platform team accounts exist only through this command (a CLI), never over HTTP. */
export async function createSuperUser(
  deps: ConsoleDeps,
  command: { readonly email: string; readonly password: string },
): Outcome<UserRecord> {
  const email = validateEmail(command.email);
  if (!email.ok) return email;
  const password = validatePassword(command.password);
  if (!password.ok) return password;
  const user: UserRecord = {
    id: deps.ids.next(),
    email: email.value,
    passwordHash: await deps.hasher.hash(password.value),
    role: "super",
    createdAt: deps.clock.now(),
  };
  return (await deps.store.createUser(user)) === "email_taken"
    ? err(domainError("CONFLICT", "That email already has an account", "tenant"))
    : ok(user);
}
