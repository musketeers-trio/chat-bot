import type {
  ListModelsResult,
  LlmProvider,
  ProbeResult,
  ProviderName,
  ProviderProbe,
} from "@chatbot/ports";

import { GeminiProvider, geminiHttpFailure } from "../gemini";

export interface ProviderProbeOptions {
  /** How to build a provider from a key. Defaults to the adapters that exist today (Google). */
  readonly factories?: Partial<Record<ProviderName, (apiKey: string) => LlmProvider>>;
  readonly now?: () => number;
  /** For tests: the fetch used to list models. */
  readonly fetch?: typeof fetch;
}

const GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

interface GoogleListedModel {
  name?: string;
  supportedGenerationMethods?: string[];
}

/** Models that are not for a text chat, whatever their methods say: speech, images, embeddings... */
const NOT_FOR_CHAT =
  /(tts|image|embedding|transcribe|robotics|computer-use|nano-banana|omni|live|audio|aqa)/;

/** `gemini-*` models that can generate text, without the `models/` prefix. */
function chatModelId(model: GoogleListedModel): string[] {
  const id = model.name?.replace(/^models\//, "");
  if (id === undefined || !id.startsWith("gemini-") || NOT_FOR_CHAT.test(id)) return [];
  return model.supportedGenerationMethods?.includes("generateContent") === true ? [id] : [];
}

const DEFAULT_FACTORIES: Partial<Record<ProviderName, (apiKey: string) => LlmProvider>> = {
  google: (apiKey) => new GeminiProvider({ apiKey }),
};

/**
 * The connection test: one tiny real request with the company's key, answered or failed. The
 * provider's own error text is never forwarded (it can echo the request) and the key is never
 * kept or logged.
 */
export function createProviderProbe(options: ProviderProbeOptions = {}): ProviderProbe {
  const factories = options.factories ?? DEFAULT_FACTORIES;
  const now = options.now ?? Date.now;
  const doFetch = options.fetch ?? fetch;
  return {
    async listModels({ provider, apiKey }): Promise<ListModelsResult> {
      if (provider !== "google") {
        return {
          ok: false,
          code: "LLM_NOT_CONFIGURED",
          message: `The ${provider} provider is not supported yet`,
        };
      }
      try {
        const response = await doFetch(`${GOOGLE_BASE_URL}/models?pageSize=200`, {
          headers: { "x-goog-api-key": apiKey },
        });
        const text = await response.text().catch(() => "");
        if (!response.ok) {
          const { code, message, details } = geminiHttpFailure(response.status, text, "", apiKey);
          return { ok: false, code, message, ...(details === undefined ? {} : { details }) };
        }
        const listed = (JSON.parse(text) as { models?: GoogleListedModel[] }).models ?? [];
        return { ok: true, models: listed.flatMap(chatModelId) };
      } catch {
        return {
          ok: false,
          code: "LLM_PROVIDER_UNAVAILABLE",
          message: "The model provider could not be reached",
        };
      }
    },
    async probe({ provider, model, apiKey }): Promise<ProbeResult> {
      const started = now();
      const elapsed = () => Math.max(0, now() - started);
      const build = factories[provider];
      if (build === undefined) {
        return {
          ok: false,
          durationMs: 0,
          code: "LLM_NOT_CONFIGURED",
          message: `The ${provider} provider is not supported yet`,
        };
      }
      try {
        const stream = build(apiKey).stream({
          model,
          system: "You are a connection check. Answer with the single word OK.",
          messages: [{ role: "user", text: "ping" }],
          tools: [],
          maxOutputTokens: 16,
        });
        for await (const part of stream) {
          if (part.type === "error") {
            return {
              ok: false,
              durationMs: elapsed(),
              code: part.error.code,
              message: part.error.message,
              ...(part.error.details === undefined ? {} : { details: part.error.details }),
            };
          }
          if (part.type === "finish") return { ok: true, durationMs: elapsed() };
        }
        return {
          ok: false,
          durationMs: elapsed(),
          code: "LLM_PROVIDER_UNAVAILABLE",
          message: "The model provider did not finish its answer",
        };
      } catch {
        return {
          ok: false,
          durationMs: elapsed(),
          code: "LLM_PROVIDER_UNAVAILABLE",
          message: "The model provider could not be reached",
        };
      }
    },
  };
}
