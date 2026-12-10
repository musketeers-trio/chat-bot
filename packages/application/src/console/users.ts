import { err, ok } from "@chatbot/domain";
import type { UserRecord } from "@chatbot/ports";

import { createSuperUser, MAX_PASSWORD, validatePassword } from "./accounts";
import { invalid, notFound, requireSuper } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

export interface UserRow {
  readonly user: UserRecord;
  readonly companyName?: string;
}

// User-facing text for the platform team's activity log.
const note = (deps: ConsoleDeps, text: string): Promise<void> =>
  deps.store.appendLog({ id: deps.ids.next(), at: deps.clock.now(), text });

/** Every account with the name of its company. Platform team only. */
export async function listUsers(deps: ConsoleDeps, actor: Actor): Outcome<readonly UserRow[]> {
  const allowed = requireSuper(actor);
  if (!allowed.ok) return allowed;
  const [users, companies] = await Promise.all([
    deps.store.listUsers(),
    deps.store.listCompanies(),
  ]);
  const names = new Map(companies.map((c) => [c.id, c.name]));
  return ok(
    users.map((user) => {
      const companyName = user.companyId === undefined ? undefined : names.get(user.companyId);
      return companyName === undefined ? { user } : { user, companyName };
    }),
  );
}

/** A new platform team account. Company accounts are only made by sign-up. */
export async function createStaff(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly email: string; readonly password: string },
): Outcome<UserRecord> {
  const allowed = requireSuper(actor);
  if (!allowed.ok) return allowed;
  const created = await createSuperUser(deps, input);
  if (!created.ok) return created;
  await note(deps, `Creaste la cuenta del equipo ${created.value.email}`);
  return created;
}

/** Sets a new password for any account. The person it belongs to is not told it. */
export async function resetPassword(
  deps: ConsoleDeps,
  actor: Actor,
  userId: string,
  password: string,
): Outcome<UserRecord> {
  const allowed = requireSuper(actor);
  if (!allowed.ok) return allowed;
  const valid = validatePassword(password);
  if (!valid.ok) return valid;
  const user = await deps.store.findUserById(userId);
  if (user === undefined) return err(notFound("User"));
  const next: UserRecord = { ...user, passwordHash: await deps.hasher.hash(valid.value) };
  await deps.store.updateUser(next);
  await note(deps, `Restableciste la contraseña de ${user.email}`);
  return ok(next);
}

/**
 * Turns an account off or on. It takes effect at once: a disabled user can neither sign in nor
 * call the API. The platform can never be left without an active platform account, and nobody
 * turns off their own.
 */
export async function setUserDisabled(
  deps: ConsoleDeps,
  actor: Actor,
  userId: string,
  disabled: boolean,
): Outcome<UserRecord> {
  const allowed = requireSuper(actor);
  if (!allowed.ok) return allowed;
  const user = await deps.store.findUserById(userId);
  if (user === undefined) return err(notFound("User"));
  if ((user.disabledAt !== undefined) === disabled) return ok(user);
  if (disabled) {
    if (user.id === actor.userId)
      return err(invalid("No puedes desactivar tu propia cuenta", "user"));
    if (user.role === "super") {
      const others = (await deps.store.listUsers()).filter(
        (u) => u.role === "super" && u.id !== user.id && u.disabledAt === undefined,
      );
      if (others.length === 0) {
        return err(invalid("Debe quedar al menos una cuenta activa del equipo", "user"));
      }
    }
  }
  const next: { -readonly [K in keyof UserRecord]: UserRecord[K] } = { ...user };
  if (disabled) next.disabledAt = deps.clock.now();
  else Reflect.deleteProperty(next, "disabledAt");
  await deps.store.updateUser(next);
  await note(deps, `${disabled ? "Desactivaste" : "Reactivaste"} la cuenta de ${user.email}`);
  return ok(next);
}

/** Any signed-in person changes their own password, proving they know the current one. */
export async function changeOwnPassword(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly current: string; readonly next: string },
): Outcome<true> {
  const valid = validatePassword(input.next);
  if (!valid.ok) return err(invalid(valid.error.message, "new_password"));
  const user = await deps.store.findUserById(actor.userId);
  if (user === undefined) return err(notFound("User"));
  const current = input.current.slice(0, MAX_PASSWORD + 1);
  if (current.length > MAX_PASSWORD || !(await deps.hasher.verify(current, user.passwordHash))) {
    return err(invalid("La contraseña actual no es correcta", "current_password"));
  }
  await deps.store.updateUser({ ...user, passwordHash: await deps.hasher.hash(valid.value) });
  await note(deps, `${user.email} cambió su contraseña`);
  return ok(true);
}
