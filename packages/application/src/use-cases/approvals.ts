import {
  domainError,
  err,
  ok,
  type ApprovalStatus,
  type Approval,
  type CallId,
  type DomainError,
  type Instant,
  type JsonObject,
  type Result,
  type Run,
  type RunId,
  type TenantId,
} from "@chatbot/domain";
import type { Clock, IdGenerator, Persistence, RunQueue } from "@chatbot/ports";

export interface DecideApprovalDeps {
  readonly persistence: Persistence;
  readonly queue: RunQueue;
  readonly clock: Clock;
  readonly ids: IdGenerator;
}

export interface DecideApprovalCommand {
  readonly tenantId: TenantId;
  readonly runId: RunId;
  readonly callId: CallId;
  readonly decision: "approve" | "reject";
  /** The hash the client was given with the pending call. It binds the decision to those arguments. */
  readonly inputHash: string;
  /** Who decided: `company:<id>` for a company API key, `user:<id>` for a console user. */
  readonly decidedBy: string;
}

/** Thrown inside the transaction to undo the decision when the run cannot move on. */
class Undo extends Error {
  constructor(readonly domain: DomainError) {
    super(domain.message);
  }
}

/**
 * A person's decision on a paused call. It is made once, atomically, together with moving the run
 * back to `in_progress` and sending it to a worker: if any of that fails nothing is decided. A
 * rejection resumes the run too; the model is told the person did not confirm.
 */
export async function decideApproval(
  deps: DecideApprovalDeps,
  command: DecideApprovalCommand,
): Promise<Result<{ readonly run: Run; readonly approval: Approval }, DomainError>> {
  try {
    return await deps.persistence.withTenant(command.tenantId, async (r) => {
      const run = await r.runs.get(command.runId);
      const approval = await r.approvals.get(command.runId, command.callId);
      if (run === undefined || approval === undefined) {
        return err(domainError("RESOURCE_NOT_FOUND", "Approval not found", "tenant"));
      }
      if (approval.inputHash !== command.inputHash) {
        return err(
          domainError(
            "APPROVAL_INVALID",
            "The decision does not match the call that is waiting",
            "tenant",
          ),
        );
      }
      if (approval.status !== "pending") {
        return err(alreadyDecided());
      }
      if (run.status !== "requires_action") {
        return err(
          domainError(
            "INVALID_STATE_TRANSITION",
            `The run is ${run.status}, not waiting`,
            "tenant",
          ),
        );
      }
      const decided = await r.approvals.decide(command.runId, command.callId, {
        status: command.decision === "approve" ? "approved" : "rejected",
        decidedAt: deps.clock.now(),
        decidedBy: command.decidedBy,
      });
      if (decided === undefined) return err(alreadyDecided());
      // The time limit counts the run's own work, not the person's thinking time: it starts over
      // from the moment the run resumes.
      const moved = await r.runs.transition(command.runId, "requires_action", "resume", {
        startedAt: deps.clock.now(),
      });
      if (!moved.ok) throw new Undo(moved.error);
      // A resume has its own job key: the run's first job is remembered and would hide this one.
      await deps.queue.enqueue({
        tenantId: command.tenantId,
        runId: command.runId,
        resumeKey: deps.ids.next(),
      });
      return ok({ run: moved.value, approval: decided });
    });
  } catch (error) {
    if (error instanceof Undo) return err(error.domain);
    return err(domainError("INTERNAL_ERROR", "Could not record the decision", "platform"));
  }
}

const alreadyDecided = (): DomainError =>
  domainError("APPROVAL_ALREADY_DECIDED", "This call was already decided", "tenant");

export interface PendingCall {
  readonly callId: CallId;
  readonly skill: string;
  readonly status: ApprovalStatus;
  readonly inputHash: string;
  /** Exactly what the person is asked to confirm. */
  readonly arguments: JsonObject;
  readonly createdAt: Instant;
}

/** The calls of a run that asked for confirmation, with their exact arguments. */
export async function listRunApprovals(
  deps: { readonly persistence: Persistence },
  command: { readonly tenantId: TenantId; readonly runId: RunId },
): Promise<Result<readonly PendingCall[], DomainError>> {
  return deps.persistence.withTenant(command.tenantId, async (r) => {
    if ((await r.runs.get(command.runId)) === undefined) {
      return err(domainError("RESOURCE_NOT_FOUND", "Run not found", "tenant"));
    }
    const steps = await r.steps.list(command.runId);
    const calls = steps.flatMap((s) => s.toolCalls);
    const approvals = await r.approvals.listByRun(command.runId);
    return ok(
      approvals.map((a) => ({
        callId: a.callId,
        skill: a.skill,
        status: a.status,
        inputHash: a.inputHash,
        arguments: calls.find((c) => c.callId === a.callId)?.arguments ?? {},
        createdAt: a.createdAt,
      })),
    );
  });
}
