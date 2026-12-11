import {
  asClientEventId,
  asConversationId,
  asEndUserId,
  asInstant,
  asItemId,
  asRunId,
  asTenantId,
  type ClientEvent,
  type ClientEventKind,
  type ClientEventSeverity,
  type JsonObject,
} from "@chatbot/domain";
import type { ClientEventLog, ClientEventPage, ClientEventQuery } from "@chatbot/ports";

import type { SqlPool } from "./sql";

const MS = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;
const TS = (param: string): string => `to_timestamp(${param}::double precision / 1000)`;

interface Row {
  tenant_id: string;
  id: string;
  key: string;
  at_ms: string;
  kind: ClientEventKind;
  severity: ClientEventSeverity;
  conversation_id: string | null;
  run_id: string | null;
  end_user_id: string | null;
  item_id: string | null;
  code: string | null;
  detail: JsonObject | null;
}

const COLUMNS = `tenant_id, id, key, ${MS("at")} AS at_ms, kind, severity, conversation_id, run_id,
  end_user_id, item_id, code, detail`;

const toEvent = (r: Row): ClientEvent => ({
  id: asClientEventId(r.id),
  key: r.key,
  tenantId: asTenantId(r.tenant_id),
  at: asInstant(Number(r.at_ms)),
  kind: r.kind,
  severity: r.severity,
  ...(r.conversation_id === null ? {} : { conversationId: asConversationId(r.conversation_id) }),
  ...(r.run_id === null ? {} : { runId: asRunId(r.run_id) }),
  ...(r.end_user_id === null ? {} : { endUserId: asEndUserId(r.end_user_id) }),
  ...(r.item_id === null ? {} : { itemId: asItemId(r.item_id) }),
  ...(r.code === null ? {} : { code: r.code }),
  ...(r.detail === null ? {} : { detail: r.detail }),
});

/**
 * The activity log in PostgreSQL. Every filter is a bound parameter. Reading one company is
 * the caller's decision (`tenantId`); the platform team's use case omits it to read them all.
 */
export class PostgresClientEventLog implements ClientEventLog {
  constructor(private readonly pool: SqlPool) {}

  async append(event: ClientEvent): Promise<void> {
    await this.pool.query(
      `INSERT INTO client_events (tenant_id, id, key, at, kind, severity, conversation_id, run_id,
         end_user_id, item_id, code, detail)
       VALUES ($1, $2, $3, ${TS("$4")}, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)
       ON CONFLICT (tenant_id, key) DO NOTHING`,
      [
        event.tenantId,
        event.id,
        event.key,
        event.at,
        event.kind,
        event.severity,
        event.conversationId ?? null,
        event.runId ?? null,
        event.endUserId ?? null,
        event.itemId ?? null,
        event.code ?? null,
        event.detail === undefined ? null : JSON.stringify(event.detail),
      ],
    );
  }

  async list(query: ClientEventQuery): Promise<ClientEventPage> {
    const where: string[] = [];
    const params: unknown[] = [];
    const filter = (sql: (param: string) => string, value: unknown): void => {
      params.push(value);
      where.push(sql(`$${String(params.length)}`));
    };
    if (query.tenantId !== undefined) filter((p) => `tenant_id = ${p}`, query.tenantId);
    if (query.endUserId !== undefined) filter((p) => `end_user_id = ${p}`, query.endUserId);
    if (query.conversationId !== undefined) {
      filter((p) => `conversation_id = ${p}`, query.conversationId);
    }
    if (query.kinds?.length) filter((p) => `kind = ANY(${p}::text[])`, [...query.kinds]);
    if (query.severities?.length) {
      filter((p) => `severity = ANY(${p}::text[])`, [...query.severities]);
    }
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;

    const count = await this.pool.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM client_events ${clause}`,
      params,
    );
    const limit = `$${String(params.length + 1)}`;
    const offset = `$${String(params.length + 2)}`;
    const { rows } = await this.pool.query<Row>(
      `SELECT ${COLUMNS} FROM client_events ${clause}
       ORDER BY at DESC, id DESC LIMIT ${limit} OFFSET ${offset}`,
      [...params, query.perPage, (query.page - 1) * query.perPage],
    );
    return { events: rows.map(toEvent), total: count.rows[0]?.total ?? 0 };
  }
}
