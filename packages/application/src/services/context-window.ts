import {
  err,
  ok,
  type CallId,
  type Item,
  type ItemId,
  type ResponsePart,
  type Result,
  type ToolOutcome,
} from "@chatbot/domain";
import type { LlmMessage, LlmToolDefinition } from "@chatbot/ports";

export interface ContextBudget {
  readonly contextWindowTokens: number;
  /** Room kept free for the model's answer. */
  readonly reserveTokens: number;
  readonly maxToolOutputChars: number;
}

export interface BuiltContext {
  readonly messages: readonly LlmMessage[];
  /** Items left out because they were too old to fit. */
  readonly droppedItems: number;
  readonly truncatedToolOutputs: number;
  readonly estimatedTokens: number;
}

export interface ContextInput {
  readonly system: string;
  readonly tools: readonly LlmToolDefinition[];
  readonly items: readonly Item[];
  /** The user message this run answers. It is always kept. */
  readonly currentUserItemId: ItemId;
  readonly budget: ContextBudget;
}

export interface ContextTooLarge {
  readonly estimatedTokens: number;
  readonly availableTokens: number;
}

/** About four characters per token. A proposal: real tokenizers come with the F2 adapters. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 4);

const HARD_TOOL_OUTPUT_CHARS = 256;

/**
 * Orders the log into provider-neutral messages and fits it to the window: tool outputs are
 * truncated, then the oldest whole turns are dropped. A turn starts at a user message, so a tool
 * call is never separated from its result.
 */
export function buildContext(input: ContextInput): Result<BuiltContext, ContextTooLarge> {
  const fixed = estimateTokens(input.system) + estimateTokens(JSON.stringify(input.tools));
  const available = input.budget.contextWindowTokens - input.budget.reserveTokens - fixed;
  const turns = splitTurns(input.items.filter((i) => i.type !== "system_event"));
  const currentIndex = turns.findIndex((turn) => turn[0]?.id === input.currentUserItemId);
  const lastIndex = currentIndex === -1 ? turns.length - 1 : currentIndex;
  const kept = turns.slice(0, lastIndex + 1);
  const current = kept.pop() ?? [];

  let maxChars = input.budget.maxToolOutputChars;
  let rendered = render(current, maxChars);
  let cost = tokensOf(rendered.messages);
  if (cost > available && maxChars > HARD_TOOL_OUTPUT_CHARS) {
    maxChars = HARD_TOOL_OUTPUT_CHARS;
    rendered = render(current, maxChars);
    cost = tokensOf(rendered.messages);
  }
  if (cost > available) return err({ estimatedTokens: cost + fixed, availableTokens: available });

  let truncated = rendered.truncated;
  let messages: LlmMessage[] = [...rendered.messages];
  let dropped = 0;
  let stopped = false;
  for (const turn of kept.reverse()) {
    const older = render(turn, input.budget.maxToolOutputChars);
    const olderCost = tokensOf(older.messages);
    if (stopped || cost + olderCost > available) {
      stopped = true;
      dropped += turn.length;
      continue;
    }
    cost += olderCost;
    truncated += older.truncated;
    messages = [...older.messages, ...messages];
  }
  return ok({
    messages,
    droppedItems: dropped,
    truncatedToolOutputs: truncated,
    estimatedTokens: cost + fixed,
  });
}

const tokensOf = (messages: readonly LlmMessage[]): number =>
  estimateTokens(JSON.stringify(messages));

function splitTurns(items: readonly Item[]): Item[][] {
  const turns: Item[][] = [];
  for (const item of items) {
    if (item.type === "user_message" || turns.length === 0) turns.push([]);
    turns.at(-1)?.push(item);
  }
  return turns;
}

interface PendingAssistant {
  text: string;
  toolCalls: { callId: CallId; name: string; arguments: Record<string, never> }[];
  reasoning: { provider: string; payload: never }[];
}

function render(
  items: readonly Item[],
  maxToolOutputChars: number,
): { messages: LlmMessage[]; truncated: number } {
  const messages: LlmMessage[] = [];
  const names = new Map<string, string>();
  let truncated = 0;
  let pending: PendingAssistant | undefined;

  const flush = (): void => {
    if (pending === undefined) return;
    messages.push({
      role: "assistant",
      text: pending.text,
      toolCalls: pending.toolCalls,
      ...(pending.reasoning.length > 0 ? { reasoning: pending.reasoning } : {}),
    });
    pending = undefined;
  };
  const assistant = (): PendingAssistant => {
    pending ??= { text: "", toolCalls: [], reasoning: [] };
    return pending;
  };

  for (const item of items) {
    switch (item.type) {
      case "user_message":
        flush();
        messages.push({ role: "user", text: item.text });
        break;
      case "assistant_message": {
        const target = assistant();
        const text = partsToText(item.parts);
        target.text = target.text === "" ? text : `${target.text}\n${text}`;
        break;
      }
      case "tool_call":
        names.set(item.callId, item.skill);
        assistant().toolCalls.push({
          callId: item.callId,
          name: item.skill,
          arguments: item.arguments as Record<string, never>,
        });
        break;
      case "reasoning":
        assistant().reasoning.push({ provider: item.provider, payload: item.payload as never });
        break;
      case "tool_result": {
        flush();
        const content = outcomeToContent(item.outcome);
        const clipped = clip(content, maxToolOutputChars);
        if (clipped !== content) truncated += 1;
        messages.push({
          role: "tool",
          callId: item.callId,
          name: names.get(item.callId) ?? "unknown",
          content: clipped,
          isError: item.outcome.kind === "error",
        });
        break;
      }
      case "system_event":
        break;
    }
  }
  flush();
  return { messages, truncated };
}

function outcomeToContent(outcome: ToolOutcome): string {
  if (outcome.kind === "error") {
    return JSON.stringify({ error: { code: outcome.error.code, message: outcome.error.message } });
  }
  return typeof outcome.data === "string" ? outcome.data : JSON.stringify(outcome.data);
}

function clip(content: string, max: number): string {
  if (content.length <= max) return content;
  return `${content.slice(0, max)}\n[truncated ${String(content.length - max)} characters]`;
}

function partsToText(parts: readonly ResponsePart[]): string {
  return parts
    .map((part) => {
      switch (part.type) {
        case "text":
          return part.text;
        case "card":
          return part.body === undefined ? part.title : `${part.title}\n${part.body}`;
        case "options":
          return `${part.prompt}: ${part.options.map((o) => o.label).join(", ")}`;
      }
    })
    .join("\n");
}
