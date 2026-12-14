import { asCallId, type JsonObject } from "@chatbot/domain";
import type { LlmFailure, LlmMessage, LlmProvider, LlmToolDefinition } from "@chatbot/ports";
import {
  Model,
  type BaseModelConfig,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
} from "@strands-agents/sdk";

/** A provider failure that keeps the platform's stable code (`LLM_KEY_INVALID`, ...). */
export class LlmProviderError extends Error {
  constructor(readonly failure: LlmFailure) {
    super(failure.message);
    this.name = "LlmProviderError";
  }
}

export interface LlmProviderModelOptions {
  /** Already resolved for this run: it is the one that holds the company's key (BYOK). */
  readonly provider: LlmProvider;
  readonly model: string;
  readonly maxOutputTokens?: number;
}

/**
 * A Strands `Model` that streams through our `LlmProvider` port. Strands drives the agent loop;
 * the key, the capability matrix, the usage and the error mapping stay in our adapters.
 */
export class LlmProviderModel extends Model {
  private config: BaseModelConfig;

  constructor(private readonly options: LlmProviderModelOptions) {
    super();
    const caps = options.provider.capabilities(options.model);
    this.config = {
      modelId: options.model,
      maxTokens: options.maxOutputTokens ?? caps.maxOutputTokens,
      contextWindowLimit: caps.contextWindowTokens,
    };
  }

  updateConfig(modelConfig: BaseModelConfig): void {
    this.config = { ...this.config, ...modelConfig };
  }

  getConfig(): BaseModelConfig {
    return this.config;
  }

  async *stream(messages: Message[], options?: StreamOptions): AsyncGenerator<ModelStreamEvent> {
    const stream = this.options.provider.stream({
      model: this.options.model,
      system: systemText(options?.systemPrompt),
      messages: toLlmMessages(messages),
      tools: (options?.toolSpecs ?? []).map(toToolDefinition),
      maxOutputTokens: this.config.maxTokens ?? 4_096,
    });

    yield { type: "modelMessageStartEvent", role: "assistant" };
    let textOpen = false;
    const closeText = function* (): Generator<ModelStreamEvent> {
      if (textOpen) {
        textOpen = false;
        yield { type: "modelContentBlockStopEvent" };
      }
    };

    for await (const part of untilCancelled(stream, options?.cancelSignal)) {
      switch (part.type) {
        case "text_delta":
          if (!textOpen) {
            textOpen = true;
            yield { type: "modelContentBlockStartEvent" };
          }
          yield {
            type: "modelContentBlockDeltaEvent",
            delta: { type: "textDelta", text: part.text },
          };
          break;
        case "tool_call":
          yield* closeText();
          yield {
            type: "modelContentBlockStartEvent",
            start: { type: "toolUseStart", name: part.name, toolUseId: part.callId },
          };
          yield {
            type: "modelContentBlockDeltaEvent",
            delta: { type: "toolUseInputDelta", input: JSON.stringify(part.arguments) },
          };
          yield { type: "modelContentBlockStopEvent" };
          break;
        case "finish":
          yield* closeText();
          yield {
            type: "modelMessageStopEvent",
            stopReason:
              part.reason === "tool_calls"
                ? "toolUse"
                : part.reason === "length"
                  ? "maxTokens"
                  : "endTurn",
          };
          yield {
            type: "modelMetadataEvent",
            usage: {
              inputTokens: part.usage.inputTokens,
              outputTokens: part.usage.outputTokens,
              totalTokens: part.usage.inputTokens + part.usage.outputTokens,
            },
          };
          break;
        case "error":
          throw new LlmProviderError(part.error);
        // `tool_call_delta` is partial: the complete `tool_call` follows. Reasoning is not mapped
        // in the spike (see the findings).
        default:
          break;
      }
    }
  }
}

/**
 * Yields what the provider streams until the run is cancelled, then lets go of the stream at once.
 * Our `LlmProvider` port has no abort signal, so letting go (the generator's `return`) is how an
 * adapter learns it must stop. It is not awaited: a provider between two chunks may take a while
 * to notice, and cancelling must not wait for it.
 */
async function* untilCancelled<T>(
  stream: AsyncIterable<T>,
  signal: AbortSignal | undefined,
): AsyncGenerator<T> {
  const iterator = stream[Symbol.asyncIterator]();
  const cancelled =
    signal === undefined
      ? undefined
      : new Promise<"cancelled">((resolve) => {
          if (signal.aborted) resolve("cancelled");
          else
            signal.addEventListener(
              "abort",
              () => {
                resolve("cancelled");
              },
              { once: true },
            );
        });
  try {
    for (;;) {
      const next = await (cancelled === undefined
        ? iterator.next()
        : Promise.race([iterator.next(), cancelled]));
      if (next === "cancelled" || next.done === true) return;
      yield next.value;
    }
  } finally {
    void iterator.return?.();
  }
}

function systemText(prompt: StreamOptions["systemPrompt"]): string {
  if (prompt === undefined) return "";
  if (typeof prompt === "string") return prompt;
  return prompt
    .map((block) => (block.type === "textBlock" ? block.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

function toToolDefinition(spec: {
  readonly name: string;
  readonly description: string;
  readonly inputSchema?: unknown;
}): LlmToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: (spec.inputSchema ?? { type: "object", properties: {} }) as JsonObject,
  };
}

function asObject(value: unknown): JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : {};
}

function resultText(content: readonly { readonly type: string }[]): string {
  return content
    .map((block) => {
      if (block.type === "textBlock") return (block as unknown as { text: string }).text;
      if (block.type === "jsonBlock")
        return JSON.stringify((block as unknown as { json: unknown }).json);
      return "";
    })
    .filter((text) => text.length > 0)
    .join("\n");
}

/** Strands messages to the provider-neutral messages every adapter of ours already understands. */
export function toLlmMessages(messages: readonly Message[]): LlmMessage[] {
  const names = new Map<string, string>();
  const out: LlmMessage[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      let text = "";
      const toolCalls: {
        callId: ReturnType<typeof asCallId>;
        name: string;
        arguments: JsonObject;
      }[] = [];
      for (const block of message.content) {
        if (block.type === "textBlock") text += block.text;
        else if (block.type === "toolUseBlock") {
          names.set(block.toolUseId, block.name);
          toolCalls.push({
            callId: asCallId(block.toolUseId),
            name: block.name,
            arguments: asObject(block.input),
          });
        }
      }
      out.push({ role: "assistant", text, toolCalls });
      continue;
    }
    let text = "";
    for (const block of message.content) {
      if (block.type === "textBlock") text += block.text;
      else if (block.type === "toolResultBlock") {
        out.push({
          role: "tool",
          callId: asCallId(block.toolUseId),
          name: names.get(block.toolUseId) ?? "unknown",
          content: resultText(block.content),
          isError: block.status === "error",
        });
      }
    }
    if (text.length > 0) out.push({ role: "user", text });
  }
  return out;
}
