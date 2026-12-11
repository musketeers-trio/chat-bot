import type { JsonObject } from "@chatbot/domain";

export type ProviderName = "openai" | "anthropic" | "google";

/** One AI provider a company may connect, and the models listed for it. */
export interface ProviderInfo {
  readonly provider: ProviderName;
  readonly label: string;
  /** Can answer chats today. A key for another provider can be saved but a call fails. */
  readonly supported: boolean;
  /** In display order. A guide, not a gate: the provider decides which model ids exist. */
  readonly models: readonly string[];
}

/**
 * Where the providers and their models are read from: the database. The platform team changes
 * the list without a deploy (a new model is one row). Ordered as it should be shown.
 */
export interface ProviderCatalog {
  list(): Promise<readonly ProviderInfo[]>;
}

/**
 * What a new database starts with (the migration seeds the same rows) and what is used when no
 * catalog is configured. Configuration only adds: this is the floor.
 */
export const DEFAULT_PROVIDER_CATALOG: readonly ProviderInfo[] = [
  {
    provider: "anthropic",
    label: "Anthropic",
    supported: false,
    models: ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5", "claude-fable-5-2"],
  },
  {
    provider: "google",
    label: "Google",
    supported: true,
    models: [
      "gemini-3.5-flash",
      "gemini-3.8-flash",
      "gemini-3.7-flash",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "gemini-3.1-pro-preview",
      "gemini-3.1-flash-lite",
      "gemini-3-flash-preview",
      "gemini-2.5-flash",
      "gemini-2.5-pro",
      "gemini-2.5-flash-lite",
    ],
  },
  { provider: "openai", label: "OpenAI", supported: false, models: ["gpt-5", "gpt-5-mini"] },
];

export type ProbeResult =
  | { readonly ok: true; readonly durationMs: number }
  | {
      readonly ok: false;
      readonly durationMs: number;
      /** A stable platform code, such as `LLM_KEY_INVALID`. */
      readonly code: string;
      /** Safe to show: a platform sentence, not the provider's own text. */
      readonly message: string;
      /** What the provider said (status, code, a cut-down message with any key removed). */
      readonly details?: JsonObject;
    };

/**
 * Makes one tiny real call to a provider with a company's key, to check that the key, the model
 * and the provider's answer work together. It never stores or logs the key.
 */
export type ListModelsResult =
  | { readonly ok: true; readonly models: readonly string[] }
  | {
      readonly ok: false;
      readonly code: string;
      readonly message: string;
      readonly details?: JsonObject;
    };

export interface ProviderProbe {
  /**
   * The models the provider itself says this key can see, for chat. A guide: a provider may list
   * a model and still refuse it for the key, so a listed model is not a working one until tried.
   */
  listModels(input: {
    readonly provider: ProviderName;
    readonly apiKey: string;
  }): Promise<ListModelsResult>;

  probe(input: {
    readonly provider: ProviderName;
    readonly model: string;
    readonly apiKey: string;
  }): Promise<ProbeResult>;
}
