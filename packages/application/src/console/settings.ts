import { err, ok } from "@chatbot/domain";

import { invalid } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

const MAX_BYTES = 16_384;

export async function getSettings(
  deps: ConsoleDeps,
  actor: Actor,
): Outcome<Record<string, unknown> | null> {
  return ok((await deps.store.getSettings(actor.userId)) ?? null);
}

/** The front owns the shape (colors, tone, starters...). The backend stores it per user, bounded. */
export async function saveSettings(
  deps: ConsoleDeps,
  actor: Actor,
  settings: unknown,
): Outcome<Record<string, unknown>> {
  if (typeof settings !== "object" || settings === null || Array.isArray(settings)) {
    return err(invalid("The settings must be an object", "settings"));
  }
  if (JSON.stringify(settings).length > MAX_BYTES)
    return err(invalid("The settings are too large", "settings"));
  const value = settings as Record<string, unknown>;
  await deps.store.saveSettings(actor.userId, value);
  return ok(value);
}
