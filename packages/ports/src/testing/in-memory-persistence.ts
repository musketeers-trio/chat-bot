import {
  err,
  domainError,
  ok,
  transitionRun,
  isTerminalStatus,
  type Approval,
  type Conversation,
  type ConversationId,
  type DomainError,
  type Item,
  type NewItem,
  type Result,
  type Run,
  type RunId,
  type RunStatus,
  type RunTransitionEvent,
  type Step,
  type TenantId,
} from "@chatbot/domain";

import type {
  ConversationRepository,
  ItemRepository,
  Persistence,
  ApprovalRepository,
  EndUserCredential,
  EndUserCredentialRepository,
  RunPatch,
  RunRepository,
  StepRepository,
  TenantRepositories,
} from "../persistence";

interface TenantData {
  conversations: Map<string, Conversation>;
  items: Map<string, Item[]>;
  runs: Map<string, Run>;
  steps: Map<string, Step[]>;
  credentials: Map<string, EndUserCredential>;
  approvals: Map<string, Approval>;
}

const emptyTenant = (): TenantData => ({
  conversations: new Map(),
  items: new Map(),
  runs: new Map(),
  steps: new Map(),
  credentials: new Map(),
  approvals: new Map(),
});

function copyTenant(data: TenantData): TenantData {
  // Entities are immutable values, so copying the containers is a complete snapshot.
  return {
    conversations: new Map(data.conversations),
    items: new Map([...data.items].map(([k, v]) => [k, [...v]])),
    runs: new Map(data.runs),
    steps: new Map([...data.steps].map(([k, v]) => [k, [...v]])),
    credentials: new Map(data.credentials),
    approvals: new Map(data.approvals),
  };
}

/** In-memory `Persistence` with real transaction semantics: serialized, rolled back on throw. */
export class InMemoryPersistence implements Persistence {
  private readonly tenants = new Map<string, TenantData>();
  private tail: Promise<unknown> = Promise.resolve();

  withTenant<T>(
    tenantId: TenantId,
    fn: (repositories: TenantRepositories) => Promise<T>,
  ): Promise<T> {
    const run = async (): Promise<T> => {
      const before = copyTenant(this.tenants.get(tenantId) ?? emptyTenant());
      const live = this.tenants.get(tenantId) ?? emptyTenant();
      this.tenants.set(tenantId, live);
      try {
        return await fn(this.repositories(tenantId, live));
      } catch (error) {
        this.tenants.set(tenantId, before);
        throw error;
      }
    };
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  private repositories(tenantId: TenantId, data: TenantData): TenantRepositories {
    /** The threads that match, most recently active first. */
    const summaries = (match: (c: Conversation) => boolean) =>
      [...data.conversations.values()]
        .filter(match)
        .map((conversation) => {
          const last = logOf(data, conversation.id).at(-1);
          return { conversation, updatedAt: last?.createdAt ?? conversation.createdAt };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    const conversations: ConversationRepository = {
      create: (conversation) => {
        data.conversations.set(conversation.id, conversation);
        return Promise.resolve();
      },
      get: (id) => Promise.resolve(data.conversations.get(id)),
      listByUser: (userId) => Promise.resolve(summaries((c) => c.userId === userId)),
      listByEndUser: (endUserId) =>
        Promise.resolve(summaries((c) => c.endUserId !== undefined && c.endUserId === endUserId)),
      delete: (id) => {
        for (const run of [...data.runs.values()]) {
          if (run.conversationId !== id) continue;
          data.steps.delete(run.id);
          for (const [key, approval] of data.approvals) {
            if (approval.runId === run.id) data.approvals.delete(key);
          }
          data.runs.delete(run.id);
        }
        data.items.delete(id);
        data.credentials.delete(id);
        data.conversations.delete(id);
        return Promise.resolve();
      },
      rename: (id, title) => {
        const found = data.conversations.get(id);
        if (found !== undefined) data.conversations.set(id, { ...found, title });
        return Promise.resolve();
      },
    };

    const items: ItemRepository = {
      append: (newItems) => {
        const stored: Item[] = [];
        for (const draft of newItems) {
          const log = logOf(data, draft.conversationId);
          const existing = log.find((i) => i.key === draft.key);
          if (existing !== undefined) {
            stored.push(existing);
            continue;
          }
          const item = { ...draft, sequence: log.length + 1 } as Item;
          log.push(item);
          stored.push(item);
        }
        return Promise.resolve(stored);
      },
      list: (conversationId) => Promise.resolve([...logOf(data, conversationId)]),
      findByKey: (conversationId, key) =>
        Promise.resolve(logOf(data, conversationId).find((i) => i.key === key)),
    };

    const runs: RunRepository = {
      create: (run) => {
        data.runs.set(run.id, run);
        return Promise.resolve();
      },
      get: (id) => Promise.resolve(data.runs.get(id)),
      transition: (id, expected, event, patch) =>
        Promise.resolve(applyTransition(data, id, expected, event, patch)),
      requestCancel: (id) => {
        const run = data.runs.get(id);
        if (run === undefined) return Promise.resolve(undefined);
        if (isTerminalStatus(run.status)) return Promise.resolve(run);
        const updated = { ...run, cancelRequested: true };
        data.runs.set(id, updated);
        return Promise.resolve(updated);
      },
    };

    const steps: StepRepository = {
      saveIfAbsent: (step) => {
        const list = stepsOf(data, step.runId);
        const existing = list.find((s) => s.index === step.index);
        if (existing !== undefined) return Promise.resolve(existing);
        list.push(step);
        list.sort((a, b) => a.index - b.index);
        return Promise.resolve(step);
      },
      markCompleted: (runId, index) => {
        const list = stepsOf(data, runId);
        const at = list.findIndex((s) => s.index === index);
        const current = list[at];
        if (current !== undefined) list[at] = { ...current, status: "completed" };
        return Promise.resolve();
      },
      list: (runId) => Promise.resolve([...stepsOf(data, runId)]),
    };

    const endUserCredentials: EndUserCredentialRepository = {
      put: (conversationId, credential) => {
        data.credentials.set(conversationId, credential);
        return Promise.resolve();
      },
      get: (conversationId) => Promise.resolve(data.credentials.get(conversationId)),
      delete: (conversationId) => {
        data.credentials.delete(conversationId);
        return Promise.resolve();
      },
    };

    const approvalKey = (runId: string, callId: string): string => `${runId}\u0000${callId}`;
    const approvals: ApprovalRepository = {
      createIfAbsent: (approval) => {
        const key = approvalKey(approval.runId, approval.callId);
        const existing = data.approvals.get(key);
        if (existing !== undefined) return Promise.resolve(existing);
        data.approvals.set(key, approval);
        return Promise.resolve(approval);
      },
      get: (runId, callId) => Promise.resolve(data.approvals.get(approvalKey(runId, callId))),
      listByRun: (runId) =>
        Promise.resolve(
          [...data.approvals.values()]
            .filter((a) => a.runId === runId)
            .sort((a, b) => a.createdAt - b.createdAt),
        ),
      decide: (runId, callId, decision) => {
        const key = approvalKey(runId, callId);
        const found = data.approvals.get(key);
        if (found?.status !== "pending") return Promise.resolve(undefined);
        const decided: Approval = { ...found, ...decision };
        data.approvals.set(key, decided);
        return Promise.resolve(decided);
      },
    };

    return { tenantId, conversations, items, runs, steps, endUserCredentials, approvals };
  }
}

function logOf(data: TenantData, conversationId: ConversationId): Item[] {
  let log = data.items.get(conversationId);
  if (log === undefined) {
    log = [];
    data.items.set(conversationId, log);
  }
  return log;
}

function stepsOf(data: TenantData, runId: RunId): Step[] {
  let list = data.steps.get(runId);
  if (list === undefined) {
    list = [];
    data.steps.set(runId, list);
  }
  return list;
}

function applyTransition(
  data: TenantData,
  id: RunId,
  expected: RunStatus,
  event: RunTransitionEvent,
  patch: RunPatch | undefined,
): Result<Run, DomainError> {
  const run = data.runs.get(id);
  if (run === undefined) {
    return err(domainError("RESOURCE_NOT_FOUND", "Run not found", "tenant"));
  }
  if (run.status !== expected) {
    return err(
      domainError(
        "INVALID_STATE_TRANSITION",
        "Run is no longer in the expected state",
        "platform",
        {
          expected,
          actual: run.status,
        },
      ),
    );
  }
  const next = transitionRun(run.status, event);
  if (!next.ok) return next;
  const updated: Run = { ...run, status: next.value, ...patch };
  data.runs.set(id, updated);
  return ok(updated);
}

export type { NewItem };
