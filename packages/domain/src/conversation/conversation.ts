import type { BotVersionId, ConversationId, TenantId } from "../shared/ids";
import type { Instant } from "../shared/time";

export const CONVERSATION_STATUSES = ["bot", "human", "resolved", "snoozed"] as const;
export type ConversationStatus = (typeof CONVERSATION_STATUSES)[number];

/** A thread between one end user and one bot, pinned to the bot version it started with. */
export interface Conversation {
  readonly id: ConversationId;
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  readonly status: ConversationStatus;
  readonly createdAt: Instant;
}
