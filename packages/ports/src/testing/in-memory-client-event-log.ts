import type { ClientEvent } from "@chatbot/domain";

import type { ClientEventLog, ClientEventPage, ClientEventQuery } from "../client-events";

/** Plain-array log for tests. Not a reference for concurrency. */
export class InMemoryClientEventLog implements ClientEventLog {
  private readonly events: ClientEvent[] = [];

  append(event: ClientEvent): Promise<void> {
    const taken = this.events.some((e) => e.tenantId === event.tenantId && e.key === event.key);
    if (!taken) this.events.push(event);
    return Promise.resolve();
  }

  list(query: ClientEventQuery): Promise<ClientEventPage> {
    const matching = this.events
      .filter((e) => query.tenantId === undefined || e.tenantId === query.tenantId)
      .filter((e) => query.endUserId === undefined || e.endUserId === query.endUserId)
      .filter(
        (e) => query.conversationId === undefined || e.conversationId === query.conversationId,
      )
      .filter((e) => !query.kinds?.length || query.kinds.includes(e.kind))
      .filter((e) => !query.severities?.length || query.severities.includes(e.severity))
      .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    const start = (query.page - 1) * query.perPage;
    return Promise.resolve({
      events: matching.slice(start, start + query.perPage),
      total: matching.length,
    });
  }
}
