import type { LlmProvider, ProbeResult, ProviderName, ProviderProbe } from "@chatbot/ports";

import { GeminiProvider } from "../gemini";

export interface ProviderProbeOptions {
  /** How to build a provider from a key. Defaults to the adapters that exist today (Google). */
  readonly factories?: Partial<Record<ProviderName, (apiKey: string) => LlmProvider>>;
  readonly now?: () => number;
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
  return {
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
