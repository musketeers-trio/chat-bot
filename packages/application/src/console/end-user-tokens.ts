import { domainError, err, ok } from "@chatbot/domain";
import type { EndUserAttributes, EndUserTokenRecord } from "@chatbot/ports";

import { invalid, notFound } from "./guards";
import type { ConsoleDeps, Outcome } from "./types";

/** ADR 0011: short on purpose. There is no refresh token; the company's backend mints a new one. */
export const END_USER_TOKEN_TTL_MS = 15 * 60 * 1_000;

const MAX_EXTERNAL_ID = 128;
const MAX_ATTRIBUTES = 16;
const MAX_ATTRIBUTE_KEY = 64;
const MAX_ATTRIBUTE_VALUE = 256;

const ID_FIELD = "end_user.external_id";
const ATTRIBUTES_FIELD = "end_user.attributes";

export interface MintedToken {
  readonly id: string;
  /** Shown once. Only its hash is kept. */
  readonly token: string;
  readonly externalId: string;
  readonly kind: EndUserTokenRecord["kind"];
  /** Epoch milliseconds. */
  readonly expiresAt: number;
}

/** A text of 1 to 128 characters, or a whole number (what `end_user.id` already accepts). */
function externalIdOf(raw: unknown): string | undefined {
  const id = typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? String(raw) : raw;
  return typeof id === "string" && id.length > 0 && id.length <= MAX_EXTERNAL_ID ? id : undefined;
}

/** Flat, bounded and made of plain values: personal data, so nothing nested and nothing large. */
function attributesOf(raw: unknown): EndUserAttributes | undefined {
  if (raw === undefined) return {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const entries = Object.entries(raw);
  if (entries.length > MAX_ATTRIBUTES) return undefined;
  for (const [key, value] of entries) {
    if (key.length === 0 || key.length > MAX_ATTRIBUTE_KEY) return undefined;
    const plain =
      (typeof value === "string" && value.length <= MAX_ATTRIBUTE_VALUE) ||
      (typeof value === "number" && Number.isFinite(value)) ||
      typeof value === "boolean";
    if (!plain) return undefined;
  }
  return Object.fromEntries(entries);
}

/**
 * The company's backend vouches for one of its users and gets a token for that person (ADR 0010).
 * `companyId` is the company the caller's own key belongs to, already authenticated by the
 * transport. The attributes come only from this call, never from the end user.
 */
export async function mintEndUserToken(
  deps: ConsoleDeps,
  input: {
    readonly companyId: string;
    readonly externalId: unknown;
    readonly attributes?: unknown;
  },
): Outcome<MintedToken> {
  if (deps.endUserMinter === undefined) {
    return err(
      domainError(
        "INTERNAL_ERROR",
        "End-user tokens are not configured on this server",
        "platform",
      ),
    );
  }
  const company = await deps.store.getCompany(input.companyId);
  if (company === undefined) return err(notFound("Company"));
  if (company.status !== "approved") return err(invalid("The company is not active", "company"));

  const externalId = externalIdOf(input.externalId);
  if (externalId === undefined) {
    return err(
      invalid(
        `end_user.external_id must be a text of 1 to ${String(MAX_EXTERNAL_ID)} characters`,
        ID_FIELD,
      ),
    );
  }
  const attributes = attributesOf(input.attributes);
  if (attributes === undefined) {
    return err(
      invalid(
        `end_user.attributes must be an object of at most ${String(MAX_ATTRIBUTES)} text, number or boolean values`,
        ATTRIBUTES_FIELD,
      ),
    );
  }

  const minted = deps.endUserMinter.mint();
  const now = deps.clock.now();
  const record: EndUserTokenRecord = {
    id: deps.ids.next(),
    companyId: company.id,
    externalId,
    kind: "identified",
    attributes,
    tokenHash: minted.tokenHash,
    createdAt: now,
    expiresAt: now + END_USER_TOKEN_TTL_MS,
  };
  await deps.store.saveEndUserToken(record);
  // Who and when, never the person or the token (the id is the company's, the token is a secret).
  await deps.store.appendLog({
    id: deps.ids.next(),
    at: now,
    text: `${company.name} emitió un token de usuario final`,
  });
  return ok({
    id: record.id,
    token: minted.secret,
    externalId,
    kind: record.kind,
    expiresAt: record.expiresAt,
  });
}
