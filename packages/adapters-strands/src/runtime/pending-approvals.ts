import type { JsonObject } from "@chatbot/domain";
import { InterruptResponseContent, type Agent } from "@strands-agents/sdk";

export interface PendingApproval {
  readonly interruptId: string;
  /** The id of the tool call that is waiting. */
  readonly callId: string;
  readonly tool: string;
  readonly arguments: JsonObject;
  /** What the person's answer must echo back: it binds the answer to these arguments. */
  readonly digest: string;
}

/**
 * The approvals a restored agent is waiting for. The SDK keeps them in its interrupt state, which
 * it restores from the stored session. That state is typed as public but underscored, so this is
 * the one place that reads it: if the SDK moves it, only this function changes.
 */
export function pendingApprovals(agent: Agent): PendingApproval[] {
  return agent._interruptState
    .getUnansweredInterrupts()
    .filter((interrupt) => interrupt.name === "approval")
    .map((interrupt) => {
      const reason = interrupt.reason as {
        tool: string;
        arguments: JsonObject;
        digest: string;
        callId: string;
      };
      return {
        interruptId: interrupt.id,
        callId: reason.callId,
        tool: reason.tool,
        arguments: reason.arguments,
        digest: reason.digest,
      };
    });
}

/** The person's decision, in the form the paused agent understands. */
export const approvalAnswer = (pending: PendingApproval, approved: boolean) => {
  return new InterruptResponseContent({
    interruptId: pending.interruptId,
    response: { approved, digest: pending.digest },
  });
};
