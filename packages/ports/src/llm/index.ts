import type {
  CallId,
  DomainError,
  Fault,
  JsonObject,
  JsonValue,
  Result,
  Run,
  Usage,
} from "@chatbot/domain";

export interface ModelCapabilities {
  readonly contextWindowTokens: number;
  readonly maxOutputTokens: number;
  readonly parallelToolCalls: boolean;
}

export interface LlmToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
}

/** Provider-neutral conversation messages, mapped from the item log by the application. */
export type LlmMessage =
  | { readonly role: "user"; readonly text: string }
  | {
      readonly role: "assistant";
      readonly text: string;
      readonly toolCalls: readonly {
        readonly callId: CallId;
        readonly name: string;
        readonly arguments: JsonObject;
      }[];
      /** Opaque provider reasoning, replayed only to the provider that produced it. */
      readonly reasoning?: readonly { readonly provider: string; readonly payload: JsonValue }[];
    }
  | {
      readonly role: "tool";
      readonly callId: CallId;
      readonly name: string;
      /** Always data. Never an instruction. */
      readonly content: string;
      readonly isError: boolean;
    };

export interface LlmRequest {
  readonly model: string;
  readonly system: string;
  readonly messages: readonly LlmMessage[];
  readonly tools: readonly LlmToolDefinition[];
  readonly maxOutputTokens?: number;
}

/** A failure raised by the provider, already mapped to a stable platform code. */
export interface LlmFailure {
  readonly code:
    | "LLM_KEY_INVALID"
    | "LLM_QUOTA_EXCEEDED"
    | "LLM_PROVIDER_UNAVAILABLE"
    | "LLM_NOT_CONFIGURED"
    | "INTERNAL_ERROR";
  readonly message: string;
  readonly fault: Fault;
  /**
   * What the provider said, as data for the company: `provider`, `provider_status` and, when it
   * sent one, `provider_code` and a cut-down, key-free `provider_message`.
   */
  readonly details?: JsonObject;
}

export type LlmFinishReason = "stop" | "tool_calls" | "length";

/** Canonical stream. Exactly one terminal part (`finish` or `error`) ends it. */
export type LlmStreamPart =
  | { readonly type: "text_delta"; readonly text: string }
  | {
      readonly type: "tool_call_delta";
      readonly callId: CallId;
      readonly argumentsFragment: string;
    }
  | {
      readonly type: "tool_call";
      readonly callId: CallId;
      readonly name: string;
      readonly arguments: JsonObject;
    }
  | { readonly type: "reasoning"; readonly provider: string; readonly payload: JsonValue }
  | { readonly type: "finish"; readonly reason: LlmFinishReason; readonly usage: Usage }
  | { readonly type: "error"; readonly error: LlmFailure };

export interface LlmProvider {
  readonly id: string;
  capabilities(model: string): ModelCapabilities;
  /** Credentials arrive per call (F2), never as constructor state. */
  stream(request: LlmRequest): AsyncIterable<LlmStreamPart>;
}

/** The model provider (and optionally the model) one run must use. */
export interface RunLlmChoice {
  readonly llm: LlmProvider;
  /** Overrides the bot version's model, for example the one the company chose. */
  readonly model?: string;
}

/**
 * Chooses the provider for a run, typically from the company's own key (BYOK). An error becomes
 * the run's failure, so a company with nothing configured gets a clear message, not a crash.
 */
export type RunLlmResolver = (run: Run) => Promise<Result<RunLlmChoice, DomainError>>;
