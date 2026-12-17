export * from "./mcp";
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
  /** The person confirmed this call (see `confirm` on the skill). Only the run engine sets it. */
  readonly approved?: true;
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

/**
 * `webhook`: the platform's own signed envelope, sent as a POST. `http`: a plain REST call to an
 * API the company already has (method, `{param}` in the URL, arguments as the body or the query).
 * `mcp`: one tool of the company's MCP server, discovered from it (see `McpServerRecord`).
 */
export type SkillKind = "webhook" | "http" | "mcp";
export type SkillMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
/** Whether the call only reads or can change something on the company's side. */
export type SkillAccess = "read" | "write";

/**
 * `none`: the call is only signed by the platform. `user_token`: it also carries the credential
 * of the person who is talking, as a Bearer token, so the company's API applies that person's
 * own permissions. Only an `http` skill can use it.
 */
export type SkillAuth = "none" | "user_token";

/** A skill a company registered: one capability of its own app that the assistant may call. */
export interface SkillRecord {
  readonly id: string;
  readonly companyId: string;
  /** The name the model sees. Unique within the company. */
  readonly slug: string;
  /** What the model reads to decide when to use it. */
  readonly description: string;
  /** The company's endpoint (HTTPS). An `http` skill may have `{param}` placeholders in the path. */
  readonly url: string;
  readonly kind: SkillKind;
  /** Always `POST` for a `webhook` skill. */
  readonly method: SkillMethod;
  readonly access: SkillAccess;
  readonly auth: SkillAuth;
  /**
   * Each call waits for the person to confirm it before it runs. Always on for a write that acts
   * with the person's own credential.
   */
  readonly confirm: boolean;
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
  /** Only for an `mcp` skill: the server it came from and the tool's own name on that server. */
  readonly mcp?: McpToolRef;
  /**
   * The one app the skill belongs to; apps never share skills. Set on insert and never changed by
   * an update. Absent only for skills made before apps existed.
   */
  readonly appId?: string;
  /**
   * The skill's own rule, in the company's words (for example "ask for the order number first").
   * Absent means none. `confirm` and `access` hold the rest of the skill's rule.
   */
  readonly rule?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface McpToolRef {
  readonly serverId: string;
  /** The tool's name on the server, exactly as `tools/list` gave it (the slug is sanitized). */
  readonly tool: string;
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
  /** Default `webhook`. */
  readonly kind?: SkillKind;
  /** Default `POST`; always `POST` for a `webhook` skill. */
  readonly method?: SkillMethod;
  readonly timeoutMs: number;
  readonly idempotent: boolean;
  /** The signing secret in the clear, opened just for this call. */
  readonly secret: string;
  /**
   * In the clear, sent as `Authorization: Bearer`. For an `http` skill with `auth: "user_token"`
   * it is the person's credential; for an `mcp` skill, the server's access token (if it has one).
   */
  readonly bearerToken?: string;
  /** Only for an `mcp` skill: which tool to call and the protocol revision the server spoke. */
  readonly mcp?: { readonly tool: string; readonly protocolVersion?: string };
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
  /**
   * Only for an `mcp` skill: the `end_user.id` the company gave when it opened the conversation,
   * handed back so its server knows who is talking. A label the company chose, never a credential.
   */
  readonly endUserId?: string;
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
