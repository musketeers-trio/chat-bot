import {
  asConversationId,
  domainError,
  err,
  ok,
  type BotVersionId,
  type Conversation,
  type DomainError,
  type Result,
  type TenantId,
} from "@chatbot/domain";
import type { Clock, IdGenerator, Persistence } from "@chatbot/ports";

export interface StartConversationDeps {
  readonly persistence: Persistence;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

export interface StartConversationCommand {
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  /** The console user who owns the thread, when there is one. */
  readonly userId?: string;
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
  };
  try {
    await deps.persistence.withTenant(command.tenantId, (r) =>
      r.conversations.create(conversation),
    );
    return ok(conversation);
  } catch {
    return err(domainError("INTERNAL_ERROR", "Could not create the conversation", "platform"));
  }
}
