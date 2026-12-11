import type {
  CallId,
  JsonObject,
  JsonValue,
  Run,
  RunId,
  TenantId,
  ToolDefinition,
  ToolError,
} from "@chatbot/domain";

export interface SkillCall {
  readonly tenantId: TenantId;
  readonly runId: RunId;
  readonly stepIndex: number;
  readonly callId: CallId;
  readonly skill: string;
  readonly arguments: JsonObject;
  /** `runId + stepIndex + callId`. Stable across retries so the callee can deduplicate. */
  readonly idempotencyKey: string;
}

export type SkillOutcome =
  | { readonly ok: true; readonly data: JsonValue }
  | { readonly ok: false; readonly error: ToolError };

/**
 * Runs one tool call. A tenant-side failure is a returned `{ ok: false }` (tool errors are data).
 * Throwing means a platform failure: the job is retried, never fed to the model.
 */
export interface SkillExecutor {
  execute(call: SkillCall): Promise<SkillOutcome>;
}

/** A skill a company registered: one capability of its own app that the assistant may call. */
export interface SkillRecord {
  readonly id: string;
  readonly companyId: string;
  /** The name the model sees. Unique within the company. */
  readonly slug: string;
  /** What the model reads to decide when to use it. */
  readonly description: string;
  /** The company's endpoint (HTTPS). Called with a signed POST. */
  readonly url: string;
  /** JSON Schema of the arguments, in the strict subset (see the domain). */
  readonly inputSchema: JsonObject;
  readonly timeoutMs: number;
  /** Safe to call twice: only then is a failed call retried once. */
  readonly idempotent: boolean;
  /** A disabled skill is never offered to the model. */
  readonly enabled: boolean;
  /** Goes up on every edit of what the assistant sees or calls. */
  readonly version: number;
  /** The signing secret, sealed. Never leaves the server in the clear except to sign a call. */
  readonly sealedSecret: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface SkillRegistry {
  /** By slug. */
  list(companyId: string): Promise<readonly SkillRecord[]>;
  listEnabled(companyId: string): Promise<readonly SkillRecord[]>;
  get(companyId: string, id: string): Promise<SkillRecord | undefined>;
  findBySlug(companyId: string, slug: string): Promise<SkillRecord | undefined>;
  /** `slug_taken` when the company already has a skill with that slug. */
  insert(skill: SkillRecord): Promise<"created" | "slug_taken">;
  /** Replaces every field of an existing skill except its id and company. */
  update(skill: SkillRecord): Promise<void>;
  delete(companyId: string, id: string): Promise<void>;
}

/** One signed call to a company's endpoint. */
export interface SkillInvocation {
  readonly url: string;
  readonly timeoutMs: number;
  readonly idempotent: boolean;
  /** The signing secret in the clear, opened just for this call. */
  readonly secret: string;
  readonly slug: string;
  readonly version: number;
  readonly arguments: JsonObject;
  /** `test` is a call the company asked for from its console, with made-up data. */
  readonly mode: "live" | "test";
  readonly callId: string;
  /** Becomes `webhook-id`. Stable across retries so the company can deduplicate. */
  readonly messageId: string;
  readonly runId?: string;
  readonly conversationId?: string;
}

export interface SkillInvocationResult {
  /** What the assistant is told: the company's answer, or a named error. */
  readonly outcome: SkillOutcome;
  /** The HTTP status, when the endpoint answered. */
  readonly status?: number;
  readonly durationMs: number;
  /** The start of the answer, for the console's test screen. */
  readonly excerpt?: string;
}

/**
 * Builds, signs and sends the call and turns the answer into a `SkillOutcome`. Failures of the
 * company's endpoint are returned, never thrown (the assistant reads them as data).
 */
export interface SkillInvoker {
  invoke(invocation: SkillInvocation): Promise<SkillInvocationResult>;
}

/** The tools the assistant is offered in one run: the skills of the run's company that are enabled. */
export type RunToolsResolver = (run: Run) => Promise<readonly ToolDefinition[]>;
