import type { CallId, RunId, TenantId } from "../shared/ids";
import type { Instant } from "../shared/time";

export type ApprovalStatus = "pending" | "approved" | "rejected";

/**
 * A person's decision on one sensitive tool call of a run. The call itself (name and arguments)
 * is already stored in the run's step; the hash binds the decision to those exact arguments.
 * It is decided once: after that it never changes.
 */
export interface Approval {
  readonly tenantId: TenantId;
  readonly runId: RunId;
  readonly callId: CallId;
  readonly skill: string;
  /** SHA-256 (hex) of the canonical JSON of the skill name and the arguments. What the client echoes back. */
  readonly inputHash: string;
  readonly status: ApprovalStatus;
  readonly createdAt: Instant;
  readonly decidedAt?: Instant;
  /** Who decided: `company:<id>` for the company's API key, `user:<id>` for a console user. */
  readonly decidedBy?: string;
}
