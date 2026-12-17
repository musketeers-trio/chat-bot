import type { BotVersionId, ConversationId, EndUserId, TenantId } from "../shared/ids";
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
  /** The signed-in console user who owns the thread. Absent on threads made before accounts. */
  readonly userId?: string;
  readonly title?: string;
  /** Who is talking, as the company knows them (`end_user.id`). Absent when it did not say. */
  readonly endUserId?: EndUserId;
  /**
   * The company's app the thread was opened for (the app of the key that opened it). The run uses
   * that app's AI and skills. Absent: what the company has as a whole.
   */
  readonly appId?: string;
}
