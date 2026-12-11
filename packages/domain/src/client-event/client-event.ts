import type {
  ClientEventId,
  ConversationId,
  EndUserId,
  ItemId,
  RunId,
  TenantId,
} from "../shared/ids";
import type { JsonObject } from "../shared/json";
import type { Instant } from "../shared/time";

/**
 * What can happen to a person talking to a company's assistant, as far as the platform sees it.
 * A closed set: a new kind is a code change, so a typo cannot create one.
 */
export const CLIENT_EVENT_KINDS = [
  "message.received",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.requires_action",
  "skill.failed",
  "stream.disconnected",
] as const;
export type ClientEventKind = (typeof CLIENT_EVENT_KINDS)[number];

export const CLIENT_EVENT_SEVERITIES = ["info", "warn", "error"] as const;
export type ClientEventSeverity = (typeof CLIENT_EVENT_SEVERITIES)[number];

export const isClientEventKind = (value: unknown): value is ClientEventKind =>
  typeof value === "string" && (CLIENT_EVENT_KINDS as readonly string[]).includes(value);

export const isClientEventSeverity = (value: unknown): value is ClientEventSeverity =>
  typeof value === "string" && (CLIENT_EVENT_SEVERITIES as readonly string[]).includes(value);

/**
 * One line of the activity log. It holds facts and references, never the text a person wrote:
 * `itemId` points at the message, and the text is read from the conversation under the same access
 * rules (ai/app-logic/data-model.md section 6).
 */
export interface ClientEvent {
  readonly id: ClientEventId;
  /**
   * Makes an append idempotent within a company (a job may run twice), for example
   * `run.failed:<runId>`. A second event with the same key is not written.
   */
  readonly key: string;
  readonly tenantId: TenantId;
  readonly at: Instant;
  readonly kind: ClientEventKind;
  readonly severity: ClientEventSeverity;
  readonly conversationId?: ConversationId;
  readonly runId?: RunId;
  readonly endUserId?: EndUserId;
  readonly itemId?: ItemId;
  /** The stable public code of a failure (for example `SKILL_TIMEOUT`). */
  readonly code?: string;
  /** Small, non-secret context (tool name, attempts). Never message text. */
  readonly detail?: JsonObject;
}
