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
      yield await httpFailure(response, request.model, this.options.apiKey);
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

const fail = (
  code: LlmFailure["code"],
  message: string,
  fault: LlmFailure["fault"],
  details?: JsonObject,
): LlmFailure =>
  details === undefined ? { code, message, fault } : { code, message, fault, details };

const failure = (
  code: LlmFailure["code"],
  message: string,
  fault: LlmFailure["fault"],
  details?: JsonObject,
): LlmStreamPart => ({ type: "error", error: fail(code, message, fault, details) });

const MAX_PROVIDER_MESSAGE = 300;

/** Things that look like a credential, wherever the provider put them. */
const KEY_SHAPES = /\b(?:AIza|sk-|xai-|ya29\.)[\w.-]{3,}/g;

/**
 * What the provider answered, as data for the company: the status and, when it is Google's JSON,
 * its error code and message. The message is cut short and the key (ours to know, and anything
 * shaped like one) is removed first, so the answer can be shown without echoing a secret.
 */
function providerDetails(status: number, body: string, apiKey: string): JsonObject {
  const details: Record<string, JsonValue> = { provider: "google", provider_status: status };
  try {
    const error = (JSON.parse(body) as { error?: { status?: unknown; message?: unknown } }).error;
    if (typeof error?.status === "string") details["provider_code"] = error.status.slice(0, 60);
    if (typeof error?.message === "string" && error.message.trim() !== "") {
      let message = error.message;
      if (apiKey.length >= 8) message = message.split(apiKey).join("[removed]");
      message = message.replace(KEY_SHAPES, "[removed]").replace(/\s+/g, " ").trim();
      details["provider_message"] = message.slice(0, MAX_PROVIDER_MESSAGE);
    }
  } catch {
    // Not JSON (a gateway page, for example): the status alone is what there is to say.
  }
  return details;
}

/**
 * The status decides the code and the sentence we write. What the provider said travels apart, as
 * `details`, cleaned (see `providerDetails`), never mixed into our own message.
 */
export function geminiHttpFailure(
  status: number,
  text: string,
  model: string,
  apiKey: string,
): LlmFailure {
  const details = providerDetails(status, text, apiKey);
  if (status === 401 || status === 403) {
    return fail("LLM_KEY_INVALID", "The model provider rejected the API key", "tenant", details);
  }
  if (status === 404) {
    // Google answers 404 when this key's project cannot use the model (retired, or closed to new
    // users). It is the company's choice of model, so it is theirs to change, not an outage.
    return fail(
      "LLM_NOT_CONFIGURED",
      `The provider does not offer the model "${model}" to this key. Choose another model.`,
      "tenant",
      details,
    );
  }
  if (status === 429) {
    return fail(
      "LLM_QUOTA_EXCEEDED",
      "The model provider quota or rate limit was reached",
      "tenant",
      details,
    );
  }
  if (status === 400) {
    if (/API key not valid|API_KEY_INVALID/i.test(text)) {
      return fail("LLM_KEY_INVALID", "The model provider rejected the API key", "tenant", details);
    }
    return fail("INTERNAL_ERROR", "The model provider rejected the request", "platform", details);
  }
  return fail(
    "LLM_PROVIDER_UNAVAILABLE",
    `The model provider failed (HTTP ${String(status)})`,
    "platform",
    details,
  );
}

async function httpFailure(
  response: Response,
  model: string,
  apiKey: string,
): Promise<LlmStreamPart> {
  const text = await response.text().catch(() => "");
  return { type: "error", error: geminiHttpFailure(response.status, text, model, apiKey) };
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
