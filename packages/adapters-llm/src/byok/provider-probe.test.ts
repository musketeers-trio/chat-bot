import type { LlmProvider, LlmRequest, LlmStreamPart } from "@chatbot/ports";
import { describe, expect, it } from "vitest";

import { createProviderProbe } from "./provider-probe";

const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, reasoningTokens: 0 };

function provider(parts: LlmStreamPart[], seen: LlmRequest[] = []): LlmProvider {
  return {
    id: "fake",
    capabilities: () => ({
      contextWindowTokens: 1000,
      maxOutputTokens: 100,
      parallelToolCalls: false,
    }),
    stream: async function* (request) {
      seen.push(request);
      await Promise.resolve();
      yield* parts;
    },
  };
}

const input = {
  provider: "google",
  model: "gemini-2.5-flash",
  apiKey: "AIza-secret-1234",
} as const;

function probeWith(parts: LlmStreamPart[], seen: LlmRequest[] = [], keys: string[] = []) {
  let now = 1_000;
  return createProviderProbe({
    factories: {
      google: (apiKey) => {
        keys.push(apiKey);
        return provider(parts, seen);
      },
    },
    now: () => (now += 25),
  });
}

describe("createProviderProbe", () => {
  it("makes one tiny request with the key and model, and reports success with the time taken", async () => {
    const seen: LlmRequest[] = [];
    const keys: string[] = [];
    const probe = probeWith(
      [
        { type: "text_delta", text: "OK" },
        { type: "finish", reason: "stop", usage },
      ],
      seen,
      keys,
    );
    expect(await probe.probe(input)).toEqual({ ok: true, durationMs: 25 });
    expect(keys).toEqual(["AIza-secret-1234"]);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ model: "gemini-2.5-flash", tools: [] });
    expect(seen[0]?.maxOutputTokens).toBeLessThanOrEqual(64);
  });

  it("reports the provider's failure with its stable code and never its raw text or the key", async () => {
    const probe = probeWith([
      {
        type: "error",
        error: {
          code: "LLM_KEY_INVALID",
          message: "The model provider rejected the API key",
          fault: "tenant",
          details: {
            provider: "google",
            provider_status: 400,
            provider_message: "API key not valid",
          },
        },
      },
    ]);
    const result = await probe.probe(input);
    expect(result).toMatchObject({
      ok: false,
      code: "LLM_KEY_INVALID",
      message: "The model provider rejected the API key",
      details: { provider: "google", provider_status: 400, provider_message: "API key not valid" },
    });
    expect(JSON.stringify(result)).not.toContain("AIza-secret-1234");
  });

  it("treats a stream that ends without finishing as unavailable", async () => {
    const probe = probeWith([{ type: "text_delta", text: "OK" }]);
    expect(await probe.probe(input)).toMatchObject({ ok: false, code: "LLM_PROVIDER_UNAVAILABLE" });
  });

  it("treats a thrown error as unavailable without leaking its message", async () => {
    const probe = createProviderProbe({
      factories: {
        google: () => ({
          id: "boom",
          capabilities: () => ({
            contextWindowTokens: 1,
            maxOutputTokens: 1,
            parallelToolCalls: false,
          }),
          // eslint-disable-next-line require-yield -- throws before yielding, on purpose
          stream: async function* () {
            await Promise.resolve();
            throw new Error("socket hang up with AIza-secret-1234");
          },
        }),
      },
    });
    const result = await probe.probe(input);
    expect(result).toMatchObject({ ok: false, code: "LLM_PROVIDER_UNAVAILABLE" });
    expect(JSON.stringify(result)).not.toContain("AIza-secret-1234");
  });

  it("does not call a provider that has no adapter", async () => {
    const probe = probeWith([]);
    expect(await probe.probe({ ...input, provider: "openai" })).toMatchObject({
      ok: false,
      code: "LLM_NOT_CONFIGURED",
    });
  });
});
