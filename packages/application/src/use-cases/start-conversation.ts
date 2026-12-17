import {
  asConversationId,
  domainError,
  err,
  ok,
  type BotVersionId,
  type Conversation,
  type DomainError,
  type EndUserId,
  type Result,
  type TenantId,
} from "@chatbot/domain";
import type { Clock, IdGenerator, Persistence, SecretBox } from "@chatbot/ports";

import { sealEndUserCredential, type EndUserTokenInput } from "./end-user-credential";

export interface StartConversationDeps {
  readonly persistence: Persistence;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Needed only to keep the credential of the person who is talking (it is sealed). */
  readonly secrets?: SecretBox;
}

export interface StartConversationCommand {
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  /** The console user who owns the thread, when there is one. */
  readonly userId?: string;
  /** Who is talking, as the company knows them. It lets the activity log be read per person. */
  readonly endUserId?: EndUserId;
  /** The credential of the person who is talking, for skills that act as them. */
  readonly endUserToken?: EndUserTokenInput;
  /** The company's app the thread is for (its AI and skills). */
  readonly appId?: string;
}

export async function startConversation(
  deps: StartConversationDeps,
  command: StartConversationCommand,
): Promise<Result<Conversation, DomainError>> {
  const conversation: Conversation = {
    id: asConversationId(deps.ids.next()),
    tenantId: command.tenantId,
    botVersionId: command.botVersionId,
    status: "bot",
    createdAt: deps.clock.now(),
    ...(command.userId === undefined ? {} : { userId: command.userId }),
    ...(command.endUserId === undefined ? {} : { endUserId: command.endUserId }),
    ...(command.appId === undefined ? {} : { appId: command.appId }),
  };
  const credential =
    command.endUserToken === undefined
      ? undefined
      : sealEndUserCredential(deps, conversation.id, command.endUserToken);
  if (credential?.ok === false) return err(credential.error);
  try {
    // One transaction: no conversation without the credential it was created with.
    await deps.persistence.withTenant(command.tenantId, async (r) => {
      await r.conversations.create(conversation);
      if (credential !== undefined)
        await r.endUserCredentials.put(conversation.id, credential.value);
    });
    return ok(conversation);
  } catch {
    return err(domainError("INTERNAL_ERROR", "Could not create the conversation", "platform"));
  }
}
