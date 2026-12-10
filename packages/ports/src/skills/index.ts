import type { CallId, JsonObject, JsonValue, RunId, TenantId, ToolError } from "@chatbot/domain";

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
