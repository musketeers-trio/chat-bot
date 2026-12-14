import { createHash } from "node:crypto";

import { BeforeToolCallEvent, type Agent } from "@strands-agents/sdk";

/** JSON with sorted keys, so the same arguments always give the same text. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Binds an approval to the exact call it is about (tool and arguments). */
export const argumentsDigest = (tool: string, input: unknown): string =>
  createHash("sha256")
    .update(`${tool}\n${canonical(input)}`)
    .digest("hex");

/** What the person's answer must look like when the run is resumed. */
export interface ApprovalAnswer {
  readonly approved?: boolean;
  readonly digest?: string;
}

/**
 * Pauses the run before a call that needs the person's approval. The pause is a Strands interrupt:
 * the snapshot keeps it, so another worker can resume the run once the person has answered. An
 * answer for other arguments, or a no, cancels the call and the model is told so.
 */
export function requireApproval(agent: Agent, needsApproval: (tool: string) => boolean): void {
  agent.addHook(BeforeToolCallEvent, (event) => {
    const tool = event.toolUse.name;
    if (!needsApproval(tool)) return;
    const digest = argumentsDigest(tool, event.toolUse.input);
    const answer = event.interrupt<ApprovalAnswer>({
      name: "approval",
      reason: { tool, arguments: event.toolUse.input, digest, callId: event.toolUse.toolUseId },
    });
    if (answer.approved !== true) {
      event.cancel = `skill.error.rejected: The person did not confirm ${tool}`;
      return;
    }
    if (answer.digest !== digest)
      event.cancel = `skill.error.rejected: The approval was given for different arguments`;
  });
}
