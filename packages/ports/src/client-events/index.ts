import type {
  ClientEvent,
  ClientEventKind,
  ClientEventSeverity,
  ConversationId,
  EndUserId,
  TenantId,
} from "@chatbot/domain";

export interface ClientEventQuery {
  /**
   * The company to read. Absent means every company: only the platform team's use case may leave
   * it out, the log itself does not decide who may.
   */
  readonly tenantId?: TenantId;
  readonly endUserId?: EndUserId;
  readonly conversationId?: ConversationId;
  /** Any of these kinds. Absent or empty means all. */
  readonly kinds?: readonly ClientEventKind[];
  /** Any of these severities. Absent or empty means all. */
  readonly severities?: readonly ClientEventSeverity[];
  /** 1-based. */
  readonly page: number;
  readonly perPage: number;
}

export interface ClientEventPage {
  readonly events: readonly ClientEvent[];
  /** Events matching the filters, not only the ones on this page. */
  readonly total: number;
}

/** The persisted activity log. Append-only: nothing updates or deletes an event. */
export interface ClientEventLog {
  /** Idempotent by `(tenantId, key)`: an event whose key already exists is not written again. */
  append(event: ClientEvent): Promise<void>;
  /** Newest first. */
  list(query: ClientEventQuery): Promise<ClientEventPage>;
}
