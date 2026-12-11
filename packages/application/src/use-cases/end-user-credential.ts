import {
  domainError,
  err,
  ok,
  type ConversationId,
  type DomainError,
  type Result,
} from "@chatbot/domain";
import type { Clock, EndUserCredential, SecretBox } from "@chatbot/ports";

/** What a company's app hands over so the assistant can act as the person who is talking. */
export interface EndUserTokenInput {
  readonly token: string;
  /** Epoch milliseconds. The credential is dropped at this time, or after a day, whichever is first. */
  readonly expiresAt?: number;
}

/** The longest a credential is kept, whatever the company says. (proposal) */
export const MAX_CREDENTIAL_LIFETIME_MS = 24 * 60 * 60 * 1000;
const MIN_TOKEN = 8;
const MAX_TOKEN = 4_096;
/** Printable ASCII with no spaces: the shape of a bearer token. Anything else is refused. */
const TOKEN_SHAPE = /^[\x21-\x7e]+$/;

const invalid = (field: string, message: string): DomainError =>
  domainError("VALIDATION_FAILED", message, "tenant", { fields: [field] });

/**
 * Checks the credential and seals it for one conversation (the conversation id is the AAD, so a
 * copy moved to another conversation does not open). Without a secrets key it is refused:
 * it is never stored in the clear.
 */
export function sealEndUserCredential(
  deps: { readonly secrets?: SecretBox; readonly clock: Clock },
  conversationId: ConversationId,
  input: EndUserTokenInput,
): Result<EndUserCredential, DomainError> {
  const { token } = input;
  if (token.length < MIN_TOKEN || token.length > MAX_TOKEN || !TOKEN_SHAPE.test(token)) {
    return err(invalid("end_user.token", "The token is not a valid bearer token"));
  }
  const now = deps.clock.now();
  const cap = now + MAX_CREDENTIAL_LIFETIME_MS;
  if (
    input.expiresAt !== undefined &&
    (!Number.isFinite(input.expiresAt) || input.expiresAt <= now)
  ) {
    return err(invalid("end_user.expires_at", "The expiry must be a time in the future"));
  }
  if (deps.secrets === undefined) {
    return err(
      domainError("INTERNAL_ERROR", "Secret storage is not configured on the server", "platform"),
    );
  }
  const expiresAt = Math.min(input.expiresAt ?? cap, cap);
  return ok({
    sealed: deps.secrets.seal(token, conversationId),
    expiresAt: expiresAt as EndUserCredential["expiresAt"],
  });
}
