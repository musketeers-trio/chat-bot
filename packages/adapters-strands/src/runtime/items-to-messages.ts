import type { Item } from "@chatbot/domain";
import {
  JsonBlock,
  Message,
  TextBlock,
  ToolResultBlock,
  ToolUseBlock,
  type JSONValue,
} from "@strands-agents/sdk";

type Block = Message["content"][number];

/**
 * The model's view of a conversation, rebuilt from its items. The items are the truth (what the
 * API reads and what a person or the durable engine may have added); an agent's session is a view
 * of them, so when the two drift apart the session is rebuilt with this.
 *
 * Only what a provider can read is kept: messages, tool calls with their results, and results
 * with their calls. A call that never got a result is dropped (no provider accepts it), and
 * reasoning and system events are left out. Neighbours of the same side become one turn.
 */
export function itemsToMessages(items: readonly Item[]): Message[] {
  const answered = new Set<string>(
    items.flatMap((i) => (i.type === "tool_result" ? [i.callId] : [])),
  );
  const called = new Set<string>(items.flatMap((i) => (i.type === "tool_call" ? [i.callId] : [])));
  const out: Message[] = [];
  const add = (role: "user" | "assistant", block: Block) => {
    const last = out.at(-1);
    if (last?.role === role) last.content.push(block);
    else out.push(new Message({ role, content: [block] }));
  };
  const plain = (value: unknown): JSONValue => JSON.parse(JSON.stringify(value)) as JSONValue;

  for (const item of items) {
    switch (item.type) {
      case "user_message":
        add("user", new TextBlock(item.text));
        break;
      case "assistant_message": {
        const text = item.parts
          .map((p) => (p.type === "text" ? p.text : p.type === "card" ? p.title : p.prompt))
          .join("\n");
        if (text !== "") add("assistant", new TextBlock(text));
        break;
      }
      case "tool_call":
        if (answered.has(item.callId)) {
          add(
            "assistant",
            new ToolUseBlock({
              name: item.skill,
              toolUseId: item.callId,
              input: plain(item.arguments),
            }),
          );
        }
        break;
      case "tool_result":
        if (called.has(item.callId)) {
          add(
            "user",
            new ToolResultBlock({
              toolUseId: item.callId,
              status: item.outcome.kind === "error" ? "error" : "success",
              content: [
                item.outcome.kind === "error"
                  ? new TextBlock(`${item.outcome.error.code}: ${item.outcome.error.message}`)
                  : new JsonBlock({ json: plain(item.outcome.data) }),
              ],
            }),
          );
        }
        break;
      default:
        break;
    }
  }
  return out;
}
