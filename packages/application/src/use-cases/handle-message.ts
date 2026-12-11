import {
  asItemId,
  asRunId,
  domainError,
  err,
  ok,
  type ConversationId,
  type DomainError,
  type ItemId,
  type Result,
  type Run,
  type RunId,
  type TenantId,
} from "@chatbot/domain";
import type { Clock, IdGenerator, Persistence, RunQueue, SecretBox } from "@chatbot/ports";

import type { ActivityRecorder } from "../activity";
import { sealEndUserCredential, type EndUserTokenInput } from "./end-user-credential";

export interface HandleMessageDeps {
  readonly persistence: Persistence;
  readonly queue: RunQueue;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  /** Needed only to keep the credential of the person who is talking (it is sealed). */
  readonly secrets?: SecretBox;
  /** When present, an accepted message is also written to the activity log, by reference. */
  readonly activity?: ActivityRecorder;
}

export interface HandleMessageCommand {
  readonly tenantId: TenantId;
  readonly conversationId: ConversationId;
  readonly text: string;
  /** A fresh credential for the person who is talking. It replaces the stored one. */
  readonly endUserToken?: EndUserTokenInput;
}

export interface HandleMessageOutput {
  readonly runId: RunId;
  readonly conversationId: ConversationId;
  readonly userItemId: ItemId;
  readonly status: "queued";
}

/**
 * Message intake (run-lifecycle.md section 3, steps 7 to 12): store the user message, create the
 * run in `queued` pinned to the conversation's bot version, enqueue it, commit. The model is
 * never called here. If the queue is down the transaction rolls back, so no orphan run exists.
 */
export async function handleMessage(
  deps: HandleMessageDeps,
  command: HandleMessageCommand,
): Promise<Result<HandleMessageOutput, DomainError>> {
  const text = command.text.trim();
  if (text.length === 0) {
    return err(
      domainError("VALIDATION_FAILED", "The message must not be empty", "tenant", {
        field: "text",
      }),
    );
  }
  try {
    const accepted = await deps.persistence.withTenant(command.tenantId, async (repositories) => {
      const conversation = await repositories.conversations.get(command.conversationId);
      if (conversation === undefined) {
        return {
          result: err(domainError("RESOURCE_NOT_FOUND", "Conversation not found", "tenant")),
        };
      }
      if (command.endUserToken !== undefined) {
        const credential = sealEndUserCredential(deps, conversation.id, command.endUserToken);
        if (!credential.ok) return { result: err(credential.error) };
        await repositories.endUserCredentials.put(conversation.id, credential.value);
      }
      const now = deps.clock.now();
      const runId = asRunId(deps.ids.next());
      const [item] = await repositories.items.append([
        {
          id: asItemId(deps.ids.next()),
          tenantId: command.tenantId,
          conversationId: conversation.id,
          runId,
          key: `user:${runId}`,
          createdAt: now,
          type: "user_message",
          text,
        },
      ]);
      if (item === undefined) throw new Error("item was not stored");
      const run: Run = {
        id: runId,
        tenantId: command.tenantId,
        conversationId: conversation.id,
        botVersionId: conversation.botVersionId,
        status: "queued",
        triggerItemId: item.id,
        cancelRequested: false,
        createdAt: now,
      };
      await repositories.runs.create(run);
      await deps.queue.enqueue({ tenantId: command.tenantId, runId });
      return {
        result: ok({
          runId,
          conversationId: conversation.id,
          userItemId: item.id,
          status: "queued" as const,
        }),
        endUserId: conversation.endUserId,
      };
    });
    // After the commit: no line for a message that was rolled back. Never throws.
    if (accepted.result.ok) {
      const { runId, conversationId, userItemId } = accepted.result.value;
      await deps.activity?.record({
        key: `message.received:${userItemId}`,
        tenantId: command.tenantId,
        conversationId,
        runId,
        itemId: userItemId,
        kind: "message.received",
        severity: "info",
        ...(accepted.endUserId === undefined ? {} : { endUserId: accepted.endUserId }),
      });
    }
    return accepted.result;
  } catch {
    return err(domainError("INTERNAL_ERROR", "Could not accept the message", "platform"));
  }
}
