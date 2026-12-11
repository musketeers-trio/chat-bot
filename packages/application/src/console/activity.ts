import {
  asTenantId,
  err,
  isClientEventKind,
  isClientEventSeverity,
  ok,
  type ClientEvent,
  type TenantId,
} from "@chatbot/domain";

import { invalid, notFound } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_END_USER_ID = 128;
const MAX_PAGE_SIZE = 100;
const PREVIEW_CHARS = 200;

/** Key shapes that must never reach a screen, even inside what a person typed. */
const KEY_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9_-]{8,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/g,
  /whsec_[A-Za-z0-9_]+/g,
  /mk_live_[A-Za-z0-9]+/g,
  /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*/g,
];

/** A short preview of what a person wrote, with anything that looks like a key hidden. */
function previewOf(text: string): string {
  const safe = KEY_PATTERNS.reduce((out, pattern) => out.replace(pattern, "[REDACTED]"), text);
  return safe.length <= PREVIEW_CHARS ? safe : `${safe.slice(0, PREVIEW_CHARS)}…`;
}

/** What the caller asked for, as text from the transport: this use case validates every field. */
export interface ActivityFilters {
  readonly companyId?: string;
  readonly endUserId?: string;
  readonly conversationId?: string;
  readonly kinds: readonly string[];
  readonly severities: readonly string[];
  readonly page: number;
  readonly perPage: number;
}

/** One event, plus the text of the message it points at when there is one. */
export interface ActivityLine {
  readonly event: ClientEvent;
  readonly text?: string;
}

export interface ActivityPage {
  readonly lines: readonly ActivityLine[];
  readonly total: number;
}

/**
 * The activity log, by access. The platform team reads every company (and may narrow to one); a
 * company, through its console users or its own API key, reads only itself, and asking for
 * another company is a 404. The text of a message is read from the conversation, not from the log.
 */
export async function listClientActivity(
  deps: ConsoleDeps,
  actor: Actor,
  filters: ActivityFilters,
): Outcome<ActivityPage> {
  const log = deps.activityLog;
  if (log === undefined) return err(notFound("Resource"));

  let tenantId: TenantId | undefined;
  if (actor.role === "company") {
    if (actor.companyId === undefined) return err(notFound("Company"));
    if (filters.companyId !== undefined && filters.companyId !== actor.companyId) {
      return err(notFound("Company"));
    }
    tenantId = asTenantId(actor.companyId);
  } else if (filters.companyId !== undefined) {
    if (!UUID.test(filters.companyId))
      return err(invalid("company_id must be an id", "company_id"));
    tenantId = asTenantId(filters.companyId);
  }

  if (filters.conversationId !== undefined && !UUID.test(filters.conversationId)) {
    return err(invalid("conversation_id must be an id", "conversation_id"));
  }
  if (
    filters.endUserId !== undefined &&
    (filters.endUserId.length === 0 || filters.endUserId.length > MAX_END_USER_ID)
  ) {
    return err(
      invalid(`end_user_id must be 1 to ${String(MAX_END_USER_ID)} characters`, "end_user_id"),
    );
  }
  const kinds = filters.kinds.filter(isClientEventKind);
  if (kinds.length !== filters.kinds.length)
    return err(invalid("kind is not a known kind", "kind"));
  const severities = filters.severities.filter(isClientEventSeverity);
  if (severities.length !== filters.severities.length) {
    return err(invalid("severity must be info, warn or error", "severity"));
  }
  if (!Number.isInteger(filters.page) || filters.page < 1) {
    return err(invalid("page must be a whole number from 1", "page"));
  }
  if (
    !Number.isInteger(filters.perPage) ||
    filters.perPage < 1 ||
    filters.perPage > MAX_PAGE_SIZE
  ) {
    return err(invalid(`per_page must be from 1 to ${String(MAX_PAGE_SIZE)}`, "per_page"));
  }

  const page = await log.list({
    ...(tenantId === undefined ? {} : { tenantId }),
    ...(filters.endUserId === undefined ? {} : { endUserId: filters.endUserId as never }),
    ...(filters.conversationId === undefined
      ? {}
      : { conversationId: filters.conversationId as never }),
    kinds,
    severities,
    page: filters.page,
    perPage: filters.perPage,
  });
  const texts = await textsOf(deps, page.events);
  return ok({
    lines: page.events.map((event) => {
      const text = texts.get(event.id);
      return text === undefined ? { event } : { event, text };
    }),
    total: page.total,
  });
}

/** The preview of each `message.received` event, one read per conversation. Missing ones are left out. */
async function textsOf(
  deps: ConsoleDeps,
  events: readonly ClientEvent[],
): Promise<ReadonlyMap<string, string>> {
  const texts = new Map<string, string>();
  const persistence = deps.persistence;
  if (persistence === undefined) return texts;

  const byConversation = new Map<string, ClientEvent[]>();
  for (const event of events) {
    if (event.kind !== "message.received" || event.itemId === undefined) continue;
    if (event.conversationId === undefined) continue;
    const key = `${event.tenantId}|${event.conversationId}`;
    byConversation.set(key, [...(byConversation.get(key) ?? []), event]);
  }
  for (const group of byConversation.values()) {
    const [first] = group;
    if (first?.conversationId === undefined) continue;
    const conversationId = first.conversationId;
    const items = await persistence.withTenant(first.tenantId, (r) => r.items.list(conversationId));
    for (const event of group) {
      const item = items.find((i) => i.id === event.itemId);
      if (item?.type === "user_message") texts.set(event.id, previewOf(item.text));
    }
  }
  return texts;
}
