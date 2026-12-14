import { asCallId, type JsonObject } from "@chatbot/domain";
import type {
  LlmFailure,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmStreamPart,
  ModelCapabilities,
} from "@chatbot/ports";

export interface ScriptStep {
  readonly text?: string;
  readonly toolCalls?: readonly { readonly name: string; readonly arguments: JsonObject }[];
  readonly error?: LlmFailure;
}

/** Decides the model's next move from the conversation it was sent, like a real model would. */
export type Script = (request: LlmRequest, nth: number) => ScriptStep;

/**
 * A scripted `LlmProvider` for tests. Every tool call gets a fresh id on every model call, as a
 * real model does: replaying a turn does NOT reproduce the id, so an idempotency key built from it
 * cannot be rescued by luck.
 */
export class ScriptedLlm implements LlmProvider {
  readonly requests: LlmRequest[] = [];
  private issued = 0;

  constructor(
    readonly id: string,
    private readonly script: Script,
  ) {}

  capabilities(): ModelCapabilities {
    return { contextWindowTokens: 100_000, maxOutputTokens: 4_096, parallelToolCalls: true };
  }

  stream(request: LlmRequest): AsyncIterable<LlmStreamPart> {
    const nth = this.requests.length;
    this.requests.push(request);
    const dangling = danglingCall(request.messages);
    const step: ScriptStep =
      dangling === undefined
        ? this.script(request, nth)
        : {
            // Real providers reject a conversation where a tool call has no result.
            error: {
              code: "INTERNAL_ERROR",
              message: `tool call ${dangling} has no tool result`,
              fault: "platform",
            },
          };
    const parts: LlmStreamPart[] = [];
    if (step.error !== undefined) {
      parts.push({ type: "error", error: step.error });
    } else {
      if (step.text !== undefined) parts.push({ type: "text_delta", text: step.text });
      for (const call of step.toolCalls ?? []) {
        this.issued += 1;
        parts.push({
          type: "tool_call",
          callId: asCallId(`${this.id}-call-${String(this.issued)}`),
          name: call.name,
          arguments: call.arguments,
        });
      }
      parts.push({
        type: "finish",
        reason: (step.toolCalls?.length ?? 0) > 0 ? "tool_calls" : "stop",
        usage: { inputTokens: 10, outputTokens: 5, cachedInputTokens: 0, reasoningTokens: 0 },
      });
    }
    return (async function* () {
      await Promise.resolve();
      yield* parts;
    })();
  }
}

function danglingCall(messages: readonly LlmMessage[]): string | undefined {
  const answered = new Set(messages.flatMap((m) => (m.role === "tool" ? [m.callId] : [])));
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls) if (!answered.has(call.callId)) return call.callId;
  }
  return undefined;
}

/** Always answers with `text`. */
export const answers =
  (text: string): Script =>
  () => ({ text });

/** Calls one tool, then answers once it sees the tool result. */
export const toolThenAnswer =
  (name: string, args: JsonObject, answer: string): Script =>
  (request) =>
    request.messages.at(-1)?.role === "tool"
      ? { text: answer }
      : { toolCalls: [{ name, arguments: args }] };
