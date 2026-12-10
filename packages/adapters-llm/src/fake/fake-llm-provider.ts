import { ZERO_USAGE, asCallId, type JsonObject, type JsonValue, type Usage } from "@chatbot/domain";
import type {
  LlmFailure,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmStreamPart,
  ModelCapabilities,
} from "@chatbot/ports";

export interface FakeToolCall {
  readonly name: string;
  readonly arguments: JsonObject;
  /** Defaults to `call-<turn>-<position>`, which is unique within a run. */
  readonly callId?: string;
}

/** One model call: text, tool calls, an error, or a mix of text and tool calls. */
export interface FakeTurn {
  readonly text?: string;
  readonly toolCalls?: readonly FakeToolCall[];
  readonly error?: LlmFailure;
  readonly reasoning?: JsonValue;
  readonly usage?: Partial<Usage>;
}

/** Turn N answers the Nth model call of a run. Past the end, the last turn repeats. */
export type FakeScript = readonly FakeTurn[];
export type ScriptSelector = FakeScript | ((request: LlmRequest) => FakeScript);

export interface FakeLlmOptions {
  readonly capabilities?: Partial<ModelCapabilities>;
}

const DEFAULT_CAPABILITIES: ModelCapabilities = {
  contextWindowTokens: 8_000,
  maxOutputTokens: 1_000,
  parallelToolCalls: true,
};

/**
 * Deterministic LLM for tests, evals and CI. No randomness, no network, no state: the scripted
 * turn is derived from the request (assistant messages since the last user message), so a
 * restarted worker with a fresh instance continues the same script.
 */
export class FakeLlmProvider implements LlmProvider {
  readonly id = "fake";
  private readonly caps: ModelCapabilities;

  constructor(
    private readonly selector: ScriptSelector,
    options: FakeLlmOptions = {},
  ) {
    this.caps = { ...DEFAULT_CAPABILITIES, ...options.capabilities };
  }

  capabilities(_model: string): ModelCapabilities {
    return this.caps;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamPart> {
    await Promise.resolve();
    const script = typeof this.selector === "function" ? this.selector(request) : this.selector;
    const turnIndex = assistantTurnsSinceLastUser(request.messages);
    const turn = script[Math.min(turnIndex, script.length - 1)];
    if (turn === undefined) {
      yield {
        type: "error",
        error: { code: "INTERNAL_ERROR", message: "Fake script is empty", fault: "platform" },
      };
      return;
    }
    if (turn.error !== undefined) {
      yield { type: "error", error: turn.error };
      return;
    }
    if (turn.reasoning !== undefined) {
      yield { type: "reasoning", provider: this.id, payload: turn.reasoning };
    }
    const text = turn.text ?? "";
    for (const chunk of chunkText(text)) yield { type: "text_delta", text: chunk };
    const calls = turn.toolCalls ?? [];
    for (const [position, call] of calls.entries()) {
      const callId = asCallId(
        call.callId ?? `call-${String(turnIndex + 1)}-${String(position + 1)}`,
      );
      const json = JSON.stringify(call.arguments);
      const middle = Math.ceil(json.length / 2);
      yield { type: "tool_call_delta", callId, argumentsFragment: json.slice(0, middle) };
      yield { type: "tool_call_delta", callId, argumentsFragment: json.slice(middle) };
      yield { type: "tool_call", callId, name: call.name, arguments: call.arguments };
    }
    yield {
      type: "finish",
      reason: calls.length > 0 ? "tool_calls" : "stop",
      usage: { ...ZERO_USAGE, ...estimateUsage(request, text, calls), ...turn.usage },
    };
  }
}

function assistantTurnsSinceLastUser(messages: readonly LlmMessage[]): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role === "user") break;
    if (message?.role === "assistant") count += 1;
  }
  return count;
}

/** Words with their trailing space, so the deltas join back into the exact text. */
function chunkText(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [];
}

const approxTokens = (chars: number): number => Math.ceil(chars / 4);

function estimateUsage(
  request: LlmRequest,
  text: string,
  calls: readonly FakeToolCall[],
): Partial<Usage> {
  const inputChars =
    request.system.length +
    JSON.stringify(request.messages).length +
    JSON.stringify(request.tools).length;
  return {
    inputTokens: approxTokens(inputChars),
    outputTokens: approxTokens(text.length + JSON.stringify(calls).length),
  };
}
