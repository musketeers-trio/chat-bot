import {
  asBotVersionId,
  asCallId,
  asConversationId,
  asEndUserId,
  asInstant,
  asItemId,
  asRunId,
  asTenantId,
  domainError,
  err,
  ok,
  parseItemJson,
  transitionRun,
  type Approval,
  type Conversation,
  type DomainError,
  type Item,
  type NewItem,
  type Result,
  type Run,
  type Step,
  type TenantId,
  type ToolCallRequest,
  type Usage,
} from "@chatbot/domain";
import type {
  ApprovalRepository,
  ConversationRepository,
  EndUserCredentialRepository,
  ItemRepository,
  Persistence,
  RunRepository,
  StepRepository,
  TenantRepositories,
} from "@chatbot/ports";

import type { SqlClient, SqlPool } from "./sql";

const MS = (column: string): string => `(extract(epoch from ${column}) * 1000)::bigint`;
const TS = (param: string): string => `to_timestamp(${param}::double precision / 1000)`;
const num = (value: unknown): number => Number(value);

interface ItemRow {
  id: string;
  tenant_id: string;
  conversation_id: string;
  run_id: string | null;
  sequence: number;
  key: string;
  type: string;
  body: Record<string, unknown>;
  created_ms: string;
}

const ITEM_COLUMNS = `id, tenant_id, conversation_id, run_id, sequence, key, type, body, ${MS("created_at")} AS created_ms`;

function toItem(row: ItemRow): Item {
  const parsed = parseItemJson({
    ...row.body,
    type: row.type,
    id: row.id,
    tenantId: row.tenant_id,
    conversationId: row.conversation_id,
    ...(row.run_id === null ? {} : { runId: row.run_id }),
    sequence: row.sequence,
    key: row.key,
    createdAt: num(row.created_ms),
  });
  if (!parsed.ok) throw new Error(`Stored item ${row.id} is invalid: ${parsed.error.message}`);
  return parsed.value;
}

/** Everything of an item that is not a column. */
const COLUMN_FIELDS = new Set([
  "id",
  "tenantId",
  "conversationId",
  "runId",
  "key",
  "createdAt",
  "type",
]);

function itemBody(item: NewItem): Record<string, unknown> {
  return Object.fromEntries(Object.entries(item).filter(([field]) => !COLUMN_FIELDS.has(field)));
}

interface RunRow {
  id: string;
  tenant_id: string;
  conversation_id: string;
  bot_version_id: string;
  status: Run["status"];
  trigger_item_id: string;
  cancel_requested: boolean;
  created_ms: string;
  started_ms: string | null;
  finished_ms: string | null;
  error: DomainError | null;
}

const RUN_COLUMNS = `id, tenant_id, conversation_id, bot_version_id, status, trigger_item_id, cancel_requested,
  ${MS("created_at")} AS created_ms, ${MS("started_at")} AS started_ms, ${MS("finished_at")} AS finished_ms, error`;

function toRun(row: RunRow): Run {
  return {
    id: asRunId(row.id),
    tenantId: asTenantId(row.tenant_id),
    conversationId: asConversationId(row.conversation_id),
    botVersionId: asBotVersionId(row.bot_version_id),
    status: row.status,
    triggerItemId: asItemId(row.trigger_item_id),
    cancelRequested: row.cancel_requested,
    createdAt: asInstant(num(row.created_ms)),
    ...(row.started_ms === null ? {} : { startedAt: asInstant(num(row.started_ms)) }),
    ...(row.finished_ms === null ? {} : { finishedAt: asInstant(num(row.finished_ms)) }),
    ...(row.error === null ? {} : { error: row.error }),
  };
}

interface StepRow {
  tenant_id: string;
  run_id: string;
  index: number;
  status: Step["status"];
  text: string;
  tool_calls: { callId: string; skill: string; arguments: ToolCallRequest["arguments"] }[];
  finish_reason: Step["finishReason"];
  usage: Usage;
  created_ms: string;
}

const STEP_COLUMNS = `tenant_id, run_id, index, status, text, tool_calls, finish_reason, usage, ${MS("created_at")} AS created_ms`;

function toStep(row: StepRow): Step {
  return {
    runId: asRunId(row.run_id),
    tenantId: asTenantId(row.tenant_id),
    index: row.index,
    status: row.status,
    text: row.text,
    toolCalls: row.tool_calls.map((c) => ({ ...c, callId: asCallId(c.callId) })),
    finishReason: row.finish_reason,
    usage: row.usage,
    createdAt: asInstant(num(row.created_ms)),
  };
}

interface ConversationRow {
  id: string;
  bot_version_id: string;
  status: Conversation["status"];
  user_id: string | null;
  title: string | null;
  end_user_id: string | null;
  app_id: string | null;
  created_ms: string;
}

const CONVERSATION_COLUMNS = `id, bot_version_id, status, user_id, title, end_user_id, app_id, ${MS("created_at")} AS created_ms`;

const toConversation = (tenantId: TenantId, row: ConversationRow): Conversation => ({
  id: asConversationId(row.id),
  tenantId,
  botVersionId: asBotVersionId(row.bot_version_id),
  status: row.status,
  createdAt: asInstant(num(row.created_ms)),
  ...(row.user_id === null ? {} : { userId: row.user_id }),
  ...(row.title === null ? {} : { title: row.title }),
  ...(row.end_user_id === null ? {} : { endUserId: asEndUserId(row.end_user_id) }),
  ...(row.app_id === null ? {} : { appId: row.app_id }),
});

/**
 * PostgreSQL `Persistence`. `withTenant` opens a transaction and sets `app.tenant_id` with
 * `set_config(..., true)` (the same as `SET LOCAL`), never a session-level setting: a pooled
 * connection must not carry one tenant's context to the next request. Every query also filters
 * by `tenant_id`, so isolation does not depend on RLS alone (RLS is switched on in F2).
 */
export class PostgresPersistence implements Persistence {
  constructor(private readonly pool: SqlPool) {}

  withTenant<T>(
    tenantId: TenantId,
    fn: (repositories: TenantRepositories) => Promise<T>,
  ): Promise<T> {
    return this.pool.transaction(async (client) => {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
      return fn(repositoriesFor(tenantId, client));
    });
  }
}

function repositoriesFor(tenantId: TenantId, sql: SqlClient): TenantRepositories {
  /** The threads one owner has, most recently active first. `column` is one of two fixed names. */
  const listSummaries = async (column: "user_id" | "end_user_id", owner: string) => {
    const { rows } = await sql.query<ConversationRow & { updated_ms: string }>(
      `SELECT c.id, c.bot_version_id, c.status, c.user_id, c.title, c.end_user_id, c.app_id,
              ${MS("c.created_at")} AS created_ms,
              ${MS("COALESCE(MAX(i.created_at), c.created_at)")} AS updated_ms
         FROM conversations c
         LEFT JOIN items i ON i.tenant_id = c.tenant_id AND i.conversation_id = c.id
        WHERE c.tenant_id = $1 AND c.${column} = $2
        GROUP BY c.tenant_id, c.id
        ORDER BY COALESCE(MAX(i.created_at), c.created_at) DESC`,
      [tenantId, owner],
    );
    return rows.map((row) => ({
      conversation: toConversation(tenantId, row),
      updatedAt: asInstant(num(row.updated_ms)),
    }));
  };
  const conversations: ConversationRepository = {
    create: async (c: Conversation) => {
      await sql.query(
        `INSERT INTO conversations (tenant_id, id, bot_version_id, status, created_at, user_id, title, end_user_id, app_id)
         VALUES ($1, $2, $3, $4, ${TS("$5")}, $6, $7, $8, $9)`,
        [
          tenantId,
          c.id,
          c.botVersionId,
          c.status,
          c.createdAt,
          c.userId ?? null,
          c.title ?? null,
          c.endUserId ?? null,
          c.appId ?? null,
        ],
      );
    },
    get: async (id) => {
      const { rows } = await sql.query<ConversationRow>(
        `SELECT ${CONVERSATION_COLUMNS} FROM conversations WHERE tenant_id = $1 AND id = $2`,
        [tenantId, id],
      );
      const row = rows[0];
      return row === undefined ? undefined : toConversation(tenantId, row);
    },
    listByUser: (userId) => listSummaries("user_id", userId),
    listByEndUser: (endUserId) => listSummaries("end_user_id", endUserId),
    delete: async (id) => {
      // The agent's session of this conversation and the intents of its runs (not the user's
      // memory: that belongs to the person, across conversations). Before the runs go, because the
      // intents are found through them. `app.erase` is what lets this delete rows owned by a user.
      await sql.query("SELECT set_config('app.erase', 'on', true)");
      await sql.query(
        `DELETE FROM agent_kv k WHERE k.tenant_id = $1::text AND (
           starts_with(k.key, 'session/' || $2::text || '/')
           OR EXISTS (
             SELECT 1 FROM runs r
              WHERE r.tenant_id::text = $1::text AND r.conversation_id::text = $2::text
                AND starts_with(k.key, 'intents/' || r.id::text || '/')))`,
        [tenantId, id],
      );
      // Children first: the foreign keys point from steps, runs and items up to the conversation.
      await sql.query(
        `DELETE FROM steps WHERE tenant_id = $1
           AND run_id IN (SELECT id FROM runs WHERE tenant_id = $1 AND conversation_id = $2)`,
        [tenantId, id],
      );
      await sql.query(
        `DELETE FROM approvals WHERE tenant_id = $1
           AND run_id IN (SELECT id FROM runs WHERE tenant_id = $1 AND conversation_id = $2)`,
        [tenantId, id],
      );
      await sql.query(`DELETE FROM runs WHERE tenant_id = $1 AND conversation_id = $2`, [
        tenantId,
        id,
      ]);
      await sql.query(`DELETE FROM items WHERE tenant_id = $1 AND conversation_id = $2`, [
        tenantId,
        id,
      ]);
      await sql.query(
        `DELETE FROM end_user_credentials WHERE tenant_id = $1 AND conversation_id = $2`,
        [tenantId, id],
      );
      await sql.query(`DELETE FROM conversations WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    },
    rename: async (id, title) => {
      await sql.query(`UPDATE conversations SET title = $3 WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        id,
        title,
      ]);
    },
  };

  const items: ItemRepository = {
    append: async (drafts) => {
      const stored: Item[] = [];
      const locked = new Set<string>();
      for (const draft of drafts) {
        if (!locked.has(draft.conversationId)) {
          // Serializes appends to one conversation so `sequence` never collides.
          await sql.query(
            "SELECT 1 FROM conversations WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
            [tenantId, draft.conversationId],
          );
          locked.add(draft.conversationId);
        }
        const existing = await sql.query<ItemRow>(
          `SELECT ${ITEM_COLUMNS} FROM items WHERE tenant_id = $1 AND conversation_id = $2 AND key = $3`,
          [tenantId, draft.conversationId, draft.key],
        );
        if (existing.rows[0] !== undefined) {
          stored.push(toItem(existing.rows[0]));
          continue;
        }
        const inserted = await sql.query<ItemRow>(
          `INSERT INTO items (tenant_id, id, conversation_id, run_id, sequence, key, type, body, created_at)
           VALUES ($1, $2, $3, $4,
             (SELECT coalesce(max(sequence), 0) + 1 FROM items WHERE tenant_id = $1 AND conversation_id = $3),
             $5, $6, $7::jsonb, ${TS("$8")})
           RETURNING ${ITEM_COLUMNS}`,
          [
            tenantId,
            draft.id,
            draft.conversationId,
            draft.runId ?? null,
            draft.key,
            draft.type,
            JSON.stringify(itemBody(draft)),
            draft.createdAt,
          ],
        );
        const row = inserted.rows[0];
        if (row === undefined) throw new Error("item insert returned no row");
        stored.push(toItem(row));
      }
      return stored;
    },
    list: async (conversationId) => {
      const { rows } = await sql.query<ItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE tenant_id = $1 AND conversation_id = $2 ORDER BY sequence`,
        [tenantId, conversationId],
      );
      return rows.map(toItem);
    },
    findByKey: async (conversationId, key) => {
      const { rows } = await sql.query<ItemRow>(
        `SELECT ${ITEM_COLUMNS} FROM items WHERE tenant_id = $1 AND conversation_id = $2 AND key = $3`,
        [tenantId, conversationId, key],
      );
      return rows[0] === undefined ? undefined : toItem(rows[0]);
    },
  };

  const getRun = async (id: string): Promise<Run | undefined> => {
    const { rows } = await sql.query<RunRow>(
      `SELECT ${RUN_COLUMNS} FROM runs WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
    return rows[0] === undefined ? undefined : toRun(rows[0]);
  };

  const runs: RunRepository = {
    create: async (run) => {
      await sql.query(
        `INSERT INTO runs (tenant_id, id, conversation_id, bot_version_id, status, trigger_item_id,
                           cancel_requested, created_at, started_at, finished_at, error)
         VALUES ($1, $2, $3, $4, $5, $6, $7, ${TS("$8")},
                 CASE WHEN $9::bigint IS NULL THEN NULL ELSE ${TS("$9")} END,
                 CASE WHEN $10::bigint IS NULL THEN NULL ELSE ${TS("$10")} END,
                 $11::jsonb)`,
        [
          tenantId,
          run.id,
          run.conversationId,
          run.botVersionId,
          run.status,
          run.triggerItemId,
          run.cancelRequested,
          run.createdAt,
          run.startedAt ?? null,
          run.finishedAt ?? null,
          run.error === undefined ? null : JSON.stringify(run.error),
        ],
      );
    },
    get: getRun,
    transition: async (id, expected, event, patch): Promise<Result<Run, DomainError>> => {
      const next = transitionRun(expected, event);
      if (!next.ok) return next;
      const { rows } = await sql.query<RunRow>(
        `UPDATE runs SET status = $4,
                         started_at = CASE WHEN $5::bigint IS NULL THEN started_at ELSE ${TS("$5")} END,
                         finished_at = CASE WHEN $6::bigint IS NULL THEN finished_at ELSE ${TS("$6")} END,
                         error = coalesce($7::jsonb, error)
          WHERE tenant_id = $1 AND id = $2 AND status = $3
          RETURNING ${RUN_COLUMNS}`,
        [
          tenantId,
          id,
          expected,
          next.value,
          patch?.startedAt ?? null,
          patch?.finishedAt ?? null,
          patch?.error === undefined ? null : JSON.stringify(patch.error),
        ],
      );
      if (rows[0] !== undefined) return ok(toRun(rows[0]));
      // Compare-and-set lost, or the run does not exist.
      const current = await getRun(id);
      return current === undefined
        ? err(domainError("RESOURCE_NOT_FOUND", "Run not found", "tenant"))
        : err(
            domainError(
              "INVALID_STATE_TRANSITION",
              "Run is no longer in the expected state",
              "platform",
              {
                expected,
                actual: current.status,
              },
            ),
          );
    },
    requestCancel: async (id) => {
      const { rows } = await sql.query<RunRow>(
        `UPDATE runs SET cancel_requested = true
          WHERE tenant_id = $1 AND id = $2 AND status IN ('queued', 'in_progress', 'requires_action')
          RETURNING ${RUN_COLUMNS}`,
        [tenantId, id],
      );
      return rows[0] === undefined ? getRun(id) : toRun(rows[0]);
    },
  };

  const listSteps = async (runId: string): Promise<readonly Step[]> => {
    const { rows } = await sql.query<StepRow>(
      `SELECT ${STEP_COLUMNS} FROM steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY index`,
      [tenantId, runId],
    );
    return rows.map(toStep);
  };

  const steps: StepRepository = {
    saveIfAbsent: async (step) => {
      await sql.query(
        `INSERT INTO steps (tenant_id, run_id, index, status, text, tool_calls, finish_reason, usage, created_at)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8::jsonb, ${TS("$9")})
         ON CONFLICT (tenant_id, run_id, index) DO NOTHING`,
        [
          tenantId,
          step.runId,
          step.index,
          step.status,
          step.text,
          JSON.stringify(step.toolCalls),
          step.finishReason,
          JSON.stringify(step.usage),
          step.createdAt,
        ],
      );
      const stored = (await listSteps(step.runId)).find((s) => s.index === step.index);
      if (stored === undefined) throw new Error("step insert returned no row");
      return stored;
    },
    markCompleted: async (runId, index) => {
      await sql.query(
        "UPDATE steps SET status = 'completed' WHERE tenant_id = $1 AND run_id = $2 AND index = $3",
        [tenantId, runId, index],
      );
    },
    list: listSteps,
  };

  const endUserCredentials: EndUserCredentialRepository = {
    put: async (conversationId, credential) => {
      await sql.query(
        `INSERT INTO end_user_credentials (tenant_id, conversation_id, sealed, expires_at)
         VALUES ($1, $2, $3, ${TS("$4")})
         ON CONFLICT (tenant_id, conversation_id)
         DO UPDATE SET sealed = EXCLUDED.sealed, expires_at = EXCLUDED.expires_at`,
        [tenantId, conversationId, credential.sealed, credential.expiresAt],
      );
    },
    get: async (conversationId) => {
      const { rows } = await sql.query<{ sealed: string; expires_ms: string }>(
        `SELECT sealed, ${MS("expires_at")} AS expires_ms FROM end_user_credentials
          WHERE tenant_id = $1 AND conversation_id = $2`,
        [tenantId, conversationId],
      );
      const row = rows[0];
      return row === undefined
        ? undefined
        : { sealed: row.sealed, expiresAt: asInstant(num(row.expires_ms)) };
    },
    delete: async (conversationId) => {
      await sql.query(
        `DELETE FROM end_user_credentials WHERE tenant_id = $1 AND conversation_id = $2`,
        [tenantId, conversationId],
      );
    },
  };

  const APPROVAL_COLUMNS = `run_id, call_id, skill, input_hash, status, ${MS("created_at")} AS created_ms,
    ${MS("decided_at")} AS decided_ms, decided_by`;
  interface ApprovalRow {
    run_id: string;
    call_id: string;
    skill: string;
    input_hash: string;
    status: Approval["status"];
    created_ms: string;
    decided_ms: string | null;
    decided_by: string | null;
  }
  const toApproval = (row: ApprovalRow): Approval => ({
    tenantId,
    runId: asRunId(row.run_id),
    callId: asCallId(row.call_id),
    skill: row.skill,
    inputHash: row.input_hash,
    status: row.status,
    createdAt: asInstant(num(row.created_ms)),
    ...(row.decided_ms === null ? {} : { decidedAt: asInstant(num(row.decided_ms)) }),
    ...(row.decided_by === null ? {} : { decidedBy: row.decided_by }),
  });
  const approvals: ApprovalRepository = {
    createIfAbsent: async (a) => {
      await sql.query(
        `INSERT INTO approvals (tenant_id, run_id, call_id, skill, input_hash, status, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, ${TS("$7")})
         ON CONFLICT (tenant_id, run_id, call_id) DO NOTHING`,
        [tenantId, a.runId, a.callId, a.skill, a.inputHash, a.status, a.createdAt],
      );
      const { rows } = await sql.query<ApprovalRow>(
        `SELECT ${APPROVAL_COLUMNS} FROM approvals
          WHERE tenant_id = $1 AND run_id = $2 AND call_id = $3`,
        [tenantId, a.runId, a.callId],
      );
      const row = rows[0];
      if (row === undefined) throw new Error("approval was not stored");
      return toApproval(row);
    },
    get: async (runId, callId) => {
      const { rows } = await sql.query<ApprovalRow>(
        `SELECT ${APPROVAL_COLUMNS} FROM approvals
          WHERE tenant_id = $1 AND run_id = $2 AND call_id = $3`,
        [tenantId, runId, callId],
      );
      return rows[0] === undefined ? undefined : toApproval(rows[0]);
    },
    listByRun: async (runId) => {
      const { rows } = await sql.query<ApprovalRow>(
        `SELECT ${APPROVAL_COLUMNS} FROM approvals
          WHERE tenant_id = $1 AND run_id = $2 ORDER BY created_at, call_id`,
        [tenantId, runId],
      );
      return rows.map(toApproval);
    },
    decide: async (runId, callId, d) => {
      // Only a pending approval changes, so of two simultaneous decisions exactly one wins.
      const { rows } = await sql.query<ApprovalRow>(
        `UPDATE approvals SET status = $4, decided_at = ${TS("$5")}, decided_by = $6
          WHERE tenant_id = $1 AND run_id = $2 AND call_id = $3 AND status = 'pending'
          RETURNING ${APPROVAL_COLUMNS}`,
        [tenantId, runId, callId, d.status, d.decidedAt, d.decidedBy],
      );
      return rows[0] === undefined ? undefined : toApproval(rows[0]);
    },
  };

  return { tenantId, conversations, items, runs, steps, endUserCredentials, approvals };
}
