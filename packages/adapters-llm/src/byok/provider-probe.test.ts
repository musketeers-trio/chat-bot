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

describe("createProviderProbe: listModels", () => {
  const listing = (status: number, body: unknown) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchImpl = ((url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    }) as unknown as typeof fetch;
    return { fetchImpl, calls };
  };
  const named = (name: string, methods: string[] = ["generateContent"]) => ({
    name: `models/${name}`,
    supportedGenerationMethods: methods,
  });

  it("asks Google which models the key sees and keeps the ones that chat, newest names as given", async () => {
    const { fetchImpl, calls } = listing(200, {
      models: [
        named("gemini-3.5-flash"),
        named("gemini-2.5-pro"),
        named("gemini-3.8-flash-tts"),
        named("gemini-3.1-flash-image"),
        named("gemini-3.5-transcribe"),
        named("text-embedding-004", ["embedContent"]),
        named("gemini-embedding-001", ["embedContent"]),
        named("imagen-4", ["predict"]),
        named("gemini-2.5-computer-use-preview-10-2025"),
        named("gemini-3.1-pro-preview"),
      ],
    });
    const probe = createProviderProbe({ fetch: fetchImpl });
    expect(await probe.listModels({ provider: "google", apiKey: "AIza-secret-1234" })).toEqual({
      ok: true,
      models: ["gemini-3.5-flash", "gemini-2.5-pro", "gemini-3.1-pro-preview"],
    });
    expect(calls[0]?.url).toContain("/models");
    expect(calls[0]?.url).not.toContain("AIza-secret-1234");
    expect(calls[0]?.headers["x-goog-api-key"]).toBe("AIza-secret-1234");
  });

  it("reports the provider's refusal with its code and never the key", async () => {
    const { fetchImpl } = listing(400, {
      error: { status: "INVALID_ARGUMENT", message: "API key not valid" },
    });
    const result = await createProviderProbe({ fetch: fetchImpl }).listModels({
      provider: "google",
      apiKey: "AIza-secret-1234",
    });
    expect(result).toMatchObject({ ok: false, code: "LLM_KEY_INVALID" });
    expect(JSON.stringify(result)).not.toContain("AIza-secret-1234");
  });

  it("answers unavailable when the provider cannot be reached, and not-configured without an adapter", async () => {
    const failing = (() => Promise.reject(new Error("ECONNRESET"))) as unknown as typeof fetch;
    expect(
      await createProviderProbe({ fetch: failing }).listModels({
        provider: "google",
        apiKey: "AIza-secret-1234",
      }),
    ).toMatchObject({ ok: false, code: "LLM_PROVIDER_UNAVAILABLE" });
    expect(
      await createProviderProbe().listModels({ provider: "openai", apiKey: "sk-secret-1234" }),
    ).toMatchObject({ ok: false, code: "LLM_NOT_CONFIGURED" });
  });
});
