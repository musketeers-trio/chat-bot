import { asCallId } from "@chatbot/domain";
import type { LlmRequest, LlmStreamPart } from "@chatbot/ports";
import { llmProviderContract } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { GeminiProvider } from "./gemini-provider";

const sse = (...chunks: object[]): string =>
  chunks.map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("");

/** A fetch that answers with `body`, optionally split into pieces to test chunk boundaries. */
function fakeFetch(body: string, init: { status?: number; pieces?: number } = {}) {
  const calls: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetchImpl = (url: string, options: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: options.headers, body: JSON.parse(options.body) as unknown });
    const size = Math.ceil(body.length / (init.pieces ?? 1));
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < body.length; i += size)
          controller.enqueue(encoder.encode(body.slice(i, i + size)));
        controller.close();
      },
    });
    return Promise.resolve(new Response(stream, { status: init.status ?? 200 }));
  };
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const request = (overrides: Partial<LlmRequest> = {}): LlmRequest => ({
  model: "gemini-2.5-flash",
  system: "Be brief.",
  messages: [{ role: "user", text: "hi" }],
  tools: [],
  ...overrides,
});

async function collect(stream: AsyncIterable<LlmStreamPart>): Promise<LlmStreamPart[]> {
  const parts: LlmStreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

const textBody = sse(
  { candidates: [{ content: { parts: [{ text: "Hello " }] } }] },
  {
    candidates: [{ content: { parts: [{ text: "world" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 3 },
  },
);
const toolBody = sse({
  candidates: [
    {
      content: { parts: [{ functionCall: { name: "crm__lookup", args: { id: 7 } } }] },
      finishReason: "STOP",
    },
  ],
  usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 5 },
});

llmProviderContract("GeminiProvider (stubbed HTTP)", () => ({
  provider: new GeminiProvider({ apiKey: "k", fetch: fakeFetch(textBody).fetchImpl }),
  textRequest: request(),
}));

describe("GeminiProvider", () => {
  it("streams text deltas and reports usage, even when chunks split an SSE line", async () => {
    const { fetchImpl } = fakeFetch(textBody, { pieces: 17 });
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(request()),
    );
    expect(
      parts
        .filter((p) => p.type === "text_delta")
        .map((p) => p.text)
        .join(""),
    ).toBe("Hello world");
    expect(parts.at(-1)).toMatchObject({
      type: "finish",
      reason: "stop",
      usage: { inputTokens: 12, outputTokens: 3 },
    });
  });

  it("turns a functionCall into a tool_call with a deterministic id and finishes with tool_calls", async () => {
    const { fetchImpl } = fakeFetch(toolBody);
    const provider = new GeminiProvider({ apiKey: "k", fetch: fetchImpl });
    const parts = await collect(provider.stream(request()));
    expect(parts.find((p) => p.type === "tool_call")).toEqual({
      type: "tool_call",
      callId: "gem-1-1",
      name: "crm__lookup",
      arguments: { id: 7 },
    });
    expect(parts.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("sends the key in a header (never the URL) and maps system, history, tools and tool results", async () => {
    const { fetchImpl, calls } = fakeFetch(textBody);
    const provider = new GeminiProvider({ apiKey: "secret-key-123", fetch: fetchImpl });
    await collect(
      provider.stream(
        request({
          tools: [
            {
              name: "crm__lookup",
              description: "Find",
              inputSchema: { type: "object", properties: {} },
            },
          ],
          messages: [
            { role: "user", text: "look up 7" },
            {
              role: "assistant",
              text: "Checking.",
              toolCalls: [{ callId: asCallId("c1"), name: "crm__lookup", arguments: { id: 7 } }],
            },
            {
              role: "tool",
              callId: asCallId("c1"),
              name: "crm__lookup",
              content: '{"name":"Ada"}',
              isError: false,
            },
            {
              role: "tool",
              callId: asCallId("c2"),
              name: "crm__lookup",
              content: "plain text",
              isError: true,
            },
          ],
        }),
      ),
    );
    const call = calls[0];
    expect(call?.url).toContain("/models/gemini-2.5-flash:streamGenerateContent?alt=sse");
    expect(call?.url).not.toContain("secret-key-123");
    expect(call?.headers["x-goog-api-key"]).toBe("secret-key-123");
    expect(call?.body).toEqual({
      systemInstruction: { parts: [{ text: "Be brief." }] },
      contents: [
        { role: "user", parts: [{ text: "look up 7" }] },
        {
          role: "model",
          parts: [
            { text: "Checking." },
            // The model's own signature is not kept (yet), so the documented placeholder is sent
            // on the first call of the turn: without one the API refuses the next request.
            {
              functionCall: { name: "crm__lookup", args: { id: 7 } },
              thoughtSignature: "skip_thought_signature_validator",
            },
          ],
        },
        {
          role: "user",
          parts: [
            { functionResponse: { name: "crm__lookup", response: { name: "Ada" } } },
            { functionResponse: { name: "crm__lookup", response: { error: "plain text" } } },
          ],
        },
      ],
      tools: [
        {
          functionDeclarations: [
            {
              name: "crm__lookup",
              description: "Find",
              // JSON Schema as it is: the older `parameters` field rejects `additionalProperties`
              // and `["string","null"]`, which every skill schema uses.
              parametersJsonSchema: { type: "object", properties: {} },
            },
          ],
        },
      ],
    });
  });

  it("omits the tools field when there are no tools", async () => {
    const { fetchImpl, calls } = fakeFetch(textBody);
    await collect(new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(request()));
    expect(calls[0]?.body).not.toHaveProperty("tools");
  });

  it.each([
    [401, "LLM_KEY_INVALID", "tenant"],
    [403, "LLM_KEY_INVALID", "tenant"],
    [429, "LLM_QUOTA_EXCEEDED", "tenant"],
    [500, "LLM_PROVIDER_UNAVAILABLE", "platform"],
    [503, "LLM_PROVIDER_UNAVAILABLE", "platform"],
  ])("maps HTTP %i to %s without leaking the provider body", async (status, code, fault) => {
    const { fetchImpl } = fakeFetch('{"error":{"message":"key sk-LEAK-123 is bad"}}', { status });
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(request()),
    );
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ type: "error", error: { code, fault } });
    expect(JSON.stringify(parts)).not.toContain("LEAK");
  });

  it("treats a 400 about an invalid API key as a key problem", async () => {
    const { fetchImpl } = fakeFetch(
      '{"error":{"status":"INVALID_ARGUMENT","message":"API key not valid"}}',
      {
        status: 400,
      },
    );
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(request()),
    );
    expect(parts[0]).toMatchObject({ type: "error", error: { code: "LLM_KEY_INVALID" } });
  });

  it("tells a 404 apart: the model is not available for this key (the company's choice), not an outage", async () => {
    const { fetchImpl } = fakeFetch(
      '{"error":{"code":404,"message":"This model models/gemini-2.5-pro is no longer available to new users LEAK"}}',
      { status: 404 },
    );
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(
        request({ model: "gemini-2.5-pro" }),
      ),
    );
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({
      type: "error",
      error: { code: "LLM_NOT_CONFIGURED", fault: "tenant" },
    });
    const message = (parts[0] as { error: { message: string } }).error.message;
    expect(message).toContain("gemini-2.5-pro");
    expect(message).not.toContain("LEAK");
    // What Google said travels as data, so the company can see the real reason.
    expect((parts[0] as { error: { details: unknown } }).error.details).toEqual({
      provider: "google",
      provider_status: 404,
      provider_message: expect.stringContaining("no longer available to new users") as string,
    });
  });

  it("forwards what the provider said, cut short and with anything that looks like a key removed", async () => {
    const { fetchImpl } = fakeFetch(
      JSON.stringify({
        error: {
          code: 400,
          status: "INVALID_ARGUMENT",
          message: `bad request for key AIzaSyA-secret-key-0123456789abcdef and sk-LEAK-123 and my-own-key ${"x".repeat(600)}`,
        },
      }),
      { status: 400 },
    );
    const parts = await collect(
      new GeminiProvider({ apiKey: "my-own-key", fetch: fetchImpl }).stream(request()),
    );
    const details = (parts[0] as unknown as { error: { details: { provider_message: string } } })
      .error.details;
    expect(details).toMatchObject({
      provider: "google",
      provider_status: 400,
      provider_code: "INVALID_ARGUMENT",
    });
    expect(details.provider_message.length).toBeLessThanOrEqual(300);
    for (const secret of ["AIzaSyA", "LEAK", "my-own-key"]) {
      expect(JSON.stringify(parts)).not.toContain(secret);
    }
  });

  it("still reports the status when the provider's answer is not JSON", async () => {
    const { fetchImpl } = fakeFetch("<html>Bad gateway</html>", { status: 502 });
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fetchImpl }).stream(request()),
    );
    expect((parts[0] as { error: { details: unknown } }).error.details).toEqual({
      provider: "google",
      provider_status: 502,
    });
  });

  it("reports a network failure as provider unavailable", async () => {
    const failing = (() => Promise.reject(new Error("ECONNRESET"))) as unknown as typeof fetch;
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: failing }).stream(request()),
    );
    expect(parts).toEqual([
      {
        type: "error",
        error: {
          code: "LLM_PROVIDER_UNAVAILABLE",
          message: expect.any(String) as string,
          fault: "platform",
        },
      },
    ]);
  });

  it("maps MAX_TOKENS to a length finish", async () => {
    const body = sse({
      candidates: [{ content: { parts: [{ text: "cut" }] }, finishReason: "MAX_TOKENS" }],
    });
    const parts = await collect(
      new GeminiProvider({ apiKey: "k", fetch: fakeFetch(body).fetchImpl }).stream(request()),
    );
    expect(parts.at(-1)).toMatchObject({ type: "finish", reason: "length" });
  });
});
