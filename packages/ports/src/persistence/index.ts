import type {
  Approval,
  CallId,
  Conversation,
  ConversationId,
  DomainError,
  EndUserId,
  Instant,
  Item,
  NewItem,
  Result,
  Run,
  RunConfiguration,
  RunId,
  RunStatus,
  RunTransitionEvent,
  Step,
  TenantId,
  BotVersionId,
} from "@chatbot/domain";

export interface ConversationSummary {
  readonly conversation: Conversation;
  /** Time of the last item, or of creation when the thread is empty. */
  readonly updatedAt: Instant;
}

export interface ConversationRepository {
  create(conversation: Conversation): Promise<void>;
  get(id: ConversationId): Promise<Conversation | undefined>;
  /** The user's threads, most recently active first. */
  listByUser(userId: string): Promise<readonly ConversationSummary[]>;
  /** The threads opened for one of a company's own people (`end_user_id`), most recent first. */
  listByEndUser(endUserId: EndUserId): Promise<readonly ConversationSummary[]>;
  rename(id: ConversationId, title: string): Promise<void>;
  /**
   * Removes the conversation with everything that belongs to it: items, runs and steps. It is
   * permanent. A no-op for an unknown id.
   */
  delete(id: ConversationId): Promise<void>;
}

export interface ItemRepository {
  /**
   * Appends in order and assigns `sequence`. An item whose `key` already exists in the
   * conversation is not written again: the stored item is returned in its place.
   */
  append(items: readonly NewItem[]): Promise<readonly Item[]>;
  /** Whole log of the conversation in sequence order. */
  list(conversationId: ConversationId): Promise<readonly Item[]>;
  findByKey(conversationId: ConversationId, key: string): Promise<Item | undefined>;
}

export interface RunPatch {
  readonly startedAt?: Instant;
  readonly finishedAt?: Instant;
  readonly error?: DomainError;
}

export interface RunRepository {
  create(run: Run): Promise<void>;
  get(id: RunId): Promise<Run | undefined>;
  /**
   * Compare-and-set: applies `event` only if the run is still in `expected`. Two workers cannot
   * both take a run. Returns the updated run, or an error value for an illegal or lost transition.
   */
  transition(
    id: RunId,
    expected: RunStatus,
    event: RunTransitionEvent,
    patch?: RunPatch,
  ): Promise<Result<Run, DomainError>>;
  /** Sets the cancel flag. A no-op on a terminal run. Returns the run, or undefined if unknown. */
  requestCancel(id: RunId): Promise<Run | undefined>;
}

export interface StepRepository {
  /** Idempotent by `(runId, index)`: an existing step is returned unchanged. */
  saveIfAbsent(step: Step): Promise<Step>;
  markCompleted(runId: RunId, index: number): Promise<void>;
  /** Steps of the run in index order. */
  list(runId: RunId): Promise<readonly Step[]>;
}

export interface ApprovalRepository {
  /** Idempotent by `(runId, callId)`: an existing approval is returned unchanged. */
  createIfAbsent(approval: Approval): Promise<Approval>;
  get(runId: RunId, callId: CallId): Promise<Approval | undefined>;
  /** Oldest first. */
  listByRun(runId: RunId): Promise<readonly Approval[]>;
  /**
   * Compare-and-set: decides the approval only while it is still `pending`, so two decisions
   * cannot both win. Returns the decided approval, or `undefined` when it was not pending (or
   * does not exist).
   */
  decide(
    runId: RunId,
    callId: CallId,
    decision: { status: "approved" | "rejected"; decidedAt: Instant; decidedBy: string },
  ): Promise<Approval | undefined>;
}

/**
 * What a company's app handed over so the assistant can call its API as the person who is
 * talking. Only the sealed form is ever stored, and it dies with the conversation.
 */
export interface EndUserCredential {
  readonly sealed: string;
  /** After this the credential is not used, whatever the company's own token says. */
  readonly expiresAt: Instant;
}

export interface EndUserCredentialRepository {
  /** One per conversation: the latest replaces the earlier. */
  put(conversationId: ConversationId, credential: EndUserCredential): Promise<void>;
  get(conversationId: ConversationId): Promise<EndUserCredential | undefined>;
  delete(conversationId: ConversationId): Promise<void>;
}

/** Narrow read model of the pinned bot version (F6 owns the aggregate that produces it). */
export interface RunConfigurationSource {
  load(botVersionId: BotVersionId): Promise<RunConfiguration | undefined>;
}

/** Repositories bound to one tenant and one transaction. */
export interface TenantRepositories {
  readonly tenantId: TenantId;
  readonly conversations: ConversationRepository;
  readonly items: ItemRepository;
  readonly runs: RunRepository;
  readonly steps: StepRepository;
  readonly endUserCredentials: EndUserCredentialRepository;
  readonly approvals: ApprovalRepository;
}

export interface Persistence {
  /**
   * Runs `fn` in one transaction scoped to the tenant (`SET LOCAL app.tenant_id` in Postgres).
   * Commits when `fn` resolves, rolls back everything when it throws. Never nests.
   */
  withTenant<T>(
    tenantId: TenantId,
    fn: (repositories: TenantRepositories) => Promise<T>,
  ): Promise<T>;
}
