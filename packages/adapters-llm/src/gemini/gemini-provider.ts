import {
  ZERO_USAGE,
  asCallId,
  isJsonObject,
  type JsonObject,
  type JsonValue,
} from "@chatbot/domain";
import type {
  LlmFailure,
  LlmMessage,
  LlmProvider,
  LlmRequest,
  LlmStreamPart,
  ModelCapabilities,
} from "@chatbot/ports";

export interface GeminiOptions {
  /**
   * MVP ONLY: one server-side key. This breaks the "no platform key" rule (ADR 0008) on purpose
   * and goes away in F2, when the key arrives per call from the tenant's own credential.
   */
  readonly apiKey: string;
  readonly baseUrl?: string;
  /** Injected in tests. */
  readonly fetch?: typeof fetch;
}

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const CAPABILITIES: ModelCapabilities = {
  contextWindowTokens: 1_000_000,
  maxOutputTokens: 8_192,
  parallelToolCalls: true,
};

/** Google's documented value for "this call has no signature I can give back". */
const THOUGHT_SIGNATURE_SKIP = "skip_thought_signature_validator";

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args?: unknown };
  thoughtSignature?: string;
  functionResponse?: { name: string; response: JsonObject };
}

interface GeminiChunk {
  candidates?: { content?: { parts?: GeminiPart[] }; finishReason?: string }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
  };
}

/** Gemini over its REST streaming endpoint. No SDK: it is an implementation detail of this file. */
export class GeminiProvider implements LlmProvider {
  readonly id = "gemini";
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: GeminiOptions) {
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.fetchImpl = options.fetch ?? fetch;
  }

  capabilities(_model: string): ModelCapabilities {
    return CAPABILITIES;
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamPart> {
    let response: Response;
    try {
      response = await this.fetchImpl(
        `${this.baseUrl}/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          // The key travels in a header, never in the URL, so it cannot land in access logs.
          headers: { "content-type": "application/json", "x-goog-api-key": this.options.apiKey },
          body: JSON.stringify(toBody(request)),
        },
      );
    } catch {
      yield failure(
        "LLM_PROVIDER_UNAVAILABLE",
        "The model provider could not be reached",
        "platform",
      );
      return;
    }
    if (!response.ok) {
      yield await httpFailure(response);
      return;
    }
    if (response.body === null) {
      yield failure("LLM_PROVIDER_UNAVAILABLE", "The model provider sent no body", "platform");
      return;
    }

    let usage = ZERO_USAGE;
    let finishReason: string | undefined;
    let calls = 0;
    try {
      for await (const chunk of readSse(response.body)) {
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          if (part.text !== undefined && part.text !== "") {
            yield { type: "text_delta", text: part.text };
          } else if (part.functionCall !== undefined) {
            calls += 1;
            const args = part.functionCall.args;
            yield {
              type: "tool_call",
              // Gemini gives no call ids. Derive one that is unique per step and stable on retry.
              callId: asCallId(`gem-${String(request.messages.length)}-${String(calls)}`),
              name: part.functionCall.name,
              arguments: isJsonObject(args) ? args : {},
            };
          }
        }
        finishReason = chunk.candidates?.[0]?.finishReason ?? finishReason;
        const meta = chunk.usageMetadata;
        if (meta !== undefined) {
          usage = {
            inputTokens: meta.promptTokenCount ?? usage.inputTokens,
            outputTokens: meta.candidatesTokenCount ?? usage.outputTokens,
            cachedInputTokens: meta.cachedContentTokenCount ?? usage.cachedInputTokens,
            reasoningTokens: meta.thoughtsTokenCount ?? usage.reasoningTokens,
          };
        }
      }
    } catch {
      yield failure("LLM_PROVIDER_UNAVAILABLE", "The model stream was interrupted", "platform");
      return;
    }
    yield {
      type: "finish",
      reason: calls > 0 ? "tool_calls" : finishReason === "MAX_TOKENS" ? "length" : "stop",
      usage,
    };
  }
}

const failure = (
  code: LlmFailure["code"],
  message: string,
  fault: LlmFailure["fault"],
): LlmStreamPart => ({
  type: "error",
  error: { code, message, fault },
});

/** Provider messages are not forwarded: they can echo request data. Only the status decides. */
async function httpFailure(response: Response): Promise<LlmStreamPart> {
  const status = response.status;
  if (status === 401 || status === 403) {
    return failure("LLM_KEY_INVALID", "The model provider rejected the API key", "tenant");
  }
  if (status === 429) {
    return failure(
      "LLM_QUOTA_EXCEEDED",
      "The model provider quota or rate limit was reached",
      "tenant",
    );
  }
  if (status === 400) {
    const text = await response.text().catch(() => "");
    if (/API key not valid|API_KEY_INVALID/i.test(text)) {
      return failure("LLM_KEY_INVALID", "The model provider rejected the API key", "tenant");
    }
    return failure("INTERNAL_ERROR", "The model provider rejected the request", "platform");
  }
  return failure(
    "LLM_PROVIDER_UNAVAILABLE",
    `The model provider failed (HTTP ${String(status)})`,
    "platform",
  );
}

function toBody(request: LlmRequest): Record<string, unknown> {
  const contents: { role: "user" | "model"; parts: GeminiPart[] }[] = [];
  for (const message of request.messages) {
    const mapped = toContent(message);
    if (mapped === undefined) continue;
    const last = contents.at(-1);
    // Consecutive tool results must share one turn, one functionResponse per call.
    if (
      message.role === "tool" &&
      last?.role === "user" &&
      last.parts.every((p) => p.functionResponse)
    ) {
      last.parts.push(...mapped.parts);
    } else {
      contents.push(mapped);
    }
  }
  return {
    systemInstruction: { parts: [{ text: request.system }] },
    contents,
    ...(request.tools.length === 0
      ? {}
      : {
          tools: [
            {
              functionDeclarations: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parametersJsonSchema: t.inputSchema,
              })),
            },
          ],
        }),
  };
}

function toContent(
  message: LlmMessage,
): { role: "user" | "model"; parts: GeminiPart[] } | undefined {
  if (message.role === "user") return { role: "user", parts: [{ text: message.text }] };
  if (message.role === "assistant") {
    const parts: GeminiPart[] = [];
    if (message.text !== "") parts.push({ text: message.text });
    for (const call of message.toolCalls) {
      parts.push({
        functionCall: { name: call.name, args: call.arguments },
        // Gemini refuses a history whose first function call of a turn has no thought signature.
        // The real one is not stored with the call yet, so send Google's documented placeholder.
        ...(parts.some((p) => p.functionCall) ? {} : { thoughtSignature: THOUGHT_SIGNATURE_SKIP }),
      });
    }
    return parts.length === 0 ? undefined : { role: "model", parts };
  }
  const value = parseJson(message.content);
  const response: JsonObject = message.isError
    ? { error: value }
    : isJsonObject(value)
      ? value
      : { result: value };
  return { role: "user", parts: [{ functionResponse: { name: message.name, response } }] };
}

function parseJson(content: string): JsonValue {
  try {
    return JSON.parse(content) as JsonValue;
  } catch {
    return content;
  }
}

/** Yields each `data:` JSON object of a server-sent-events body, whatever the chunk boundaries. */
async function* readSse(body: ReadableStream<Uint8Array>): AsyncGenerator<GeminiChunk> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffer = "";
  const drain = function* (final: boolean): Generator<GeminiChunk> {
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = final ? "" : (events.pop() ?? "");
    for (const event of final ? events : events) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("");
      if (data !== "" && data !== "[DONE]") yield JSON.parse(data) as GeminiChunk;
    }
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      yield* drain(false);
    }
    buffer += decoder.decode();
    yield* drain(true);
  } finally {
    reader.releaseLock();
  }
}
