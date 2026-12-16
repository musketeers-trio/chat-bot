import {
  Message,
  ToolUseBlock,
  type Agent,
  type AgentResult,
  type JSONValue,
} from "@strands-agents/sdk";

import type { SkillBridge } from "../skills/skill-bridge";

type Block = Message["content"][number];

const idsOf = (messages: readonly Message[], pick: (block: Block) => string | undefined) =>
  new Set(
    messages.flatMap((message) =>
      message.content.flatMap((block) => {
        const id = pick(block);
        return id === undefined ? [] : [id];
      }),
    ),
  );

const toolUseIds = (messages: readonly Message[]) =>
  idsOf(messages, (block) => (block.type === "toolUseBlock" ? block.toolUseId : undefined));

const toolResultIds = (messages: readonly Message[]) =>
  idsOf(messages, (block) => (block.type === "toolResultBlock" ? block.toolUseId : undefined));

/**
 * Picks up where a dead worker stopped. Settles what it left pending and returns the message that
 * carries those results, or `undefined` when nothing is pending.
 *
 * Every call the run wrote down but never saw a result for is settled through the idempotent
 * bridge (the tenant answers a repeated key with its stored outcome, so nothing runs twice). If
 * the history never got the assistant's tool call (Strands adds it only after the tools finish),
 * it is rebuilt from the written-down intent first. The loop then continues with those results,
 * without asking the model for the call again.
 *
 * Returns `undefined` when nothing is pending.
 */
export async function prepareRecovery(
  agent: Agent,
  bridge: SkillBridge,
): Promise<Message | undefined> {
  const answered = toolResultIds(agent.messages);
  const pending = (await bridge.intentsOfRun()).filter((i) => !answered.has(i.toolUseId));
  if (pending.length === 0) return undefined;

  const known = toolUseIds(agent.messages);
  const missing = pending.filter((i) => !known.has(i.toolUseId));
  if (missing.length > 0) {
    agent.messages.push(
      new Message({
        role: "assistant",
        content: missing.map(
          (i) =>
            new ToolUseBlock({ name: i.name, toolUseId: i.toolUseId, input: i.input as JSONValue }),
        ),
      }),
    );
  }

  const results = [];
  for (const intent of pending) results.push(await bridge.settle(intent));
  return new Message({ role: "user", content: results });
}

/** `prepareRecovery`, then the loop continues with the settled results. */
export async function recoverRun(
  agent: Agent,
  bridge: SkillBridge,
): Promise<AgentResult | undefined> {
  const results = await prepareRecovery(agent, bridge);
  return results === undefined ? undefined : agent.invoke([results]);
}
