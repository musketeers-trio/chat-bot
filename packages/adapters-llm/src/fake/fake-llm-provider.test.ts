import { asCallId, type JsonObject } from "@chatbot/domain";
import type { LlmRequest, LlmStreamPart } from "@chatbot/ports";
import { llmProviderContract } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { FakeLlmProvider } from "./fake-llm-provider";
import { scripts } from "./scripts";

const request = (overrides: Partial<LlmRequest> = {}): LlmRequest => ({
  model: "fake-model",
  system: "You are a test bot.",
  messages: [{ role: "user", text: "hi" }],
  tools: [],
  ...overrides,
});

async function collect(stream: AsyncIterable<LlmStreamPart>): Promise<LlmStreamPart[]> {
  const parts: LlmStreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

llmProviderContract("FakeLlmProvider", () => ({
  provider: new FakeLlmProvider(scripts.plainAnswer("Hello from the fake model")),
  textRequest: request(),
}));

llmProviderContract("FakeLlmProvider (tool script)", () => ({
  provider: new FakeLlmProvider(scripts.oneTool("crm__lookup", { id: 7 }, "done")),
  textRequest: request({
    messages: [
      { role: "user", text: "hi" },
      {
        role: "assistant",
        text: "",
        toolCalls: [{ callId: asCallId("call-1-1"), name: "crm__lookup", arguments: { id: 7 } }],
      },
      {
        role: "tool",
        callId: asCallId("call-1-1"),
        name: "crm__lookup",
        content: "{}",
        isError: false,
      },
    ],
  }),
  toolRequest: request(),
}));

describe("FakeLlmProvider", () => {
  it("is deterministic: the same request always yields the same stream", async () => {
    const make = () => new FakeLlmProvider(scripts.plainAnswer("one two three"));
    expect(await collect(make().stream(request()))).toEqual(
      await collect(make().stream(request())),
    );
  });

  it("splits text into deltas that concatenate back to the scripted text", async () => {
    const provider = new FakeLlmProvider(scripts.plainAnswer("one two three"));
    const parts = await collect(provider.stream(request()));
    const deltas = parts.filter((p) => p.type === "text_delta");
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.map((d) => d.text).join("")).toBe("one two three");
  });

  it("picks the scripted turn from the messages, so a fresh instance resumes where a dead one stopped", async () => {
    const script = scripts.chainedTools(
      [
        { name: "a__one", arguments: {} },
        { name: "b__two", arguments: {} },
        { name: "c__three", arguments: {} },
      ],
      "all done",
    );
    const afterTwoSteps = request({
      messages: [
        { role: "user", text: "go" },
        {
          role: "assistant",
          text: "",
          toolCalls: [{ callId: asCallId("x"), name: "a__one", arguments: {} }],
        },
        { role: "tool", callId: asCallId("x"), name: "a__one", content: "1", isError: false },
        {
          role: "assistant",
          text: "",
          toolCalls: [{ callId: asCallId("y"), name: "b__two", arguments: {} }],
        },
        { role: "tool", callId: asCallId("y"), name: "b__two", content: "2", isError: false },
      ],
    });
    const parts = await collect(new FakeLlmProvider(script).stream(afterTwoSteps));
    const call = parts.find((p) => p.type === "tool_call");
    expect(call).toMatchObject({ name: "c__three" });
    expect(parts.at(-1)).toMatchObject({ type: "finish", reason: "tool_calls" });
  });

  it("counts only the assistant turns after the last user message", async () => {
    const provider = new FakeLlmProvider(scripts.plainAnswer("fresh"));
    const parts = await collect(
      provider.stream(
        request({
          messages: [
            { role: "user", text: "earlier" },
            { role: "assistant", text: "earlier answer", toolCalls: [] },
            { role: "user", text: "now" },
          ],
        }),
      ),
    );
    expect(
      parts
        .filter((p) => p.type === "text_delta")
        .map((p) => p.text)
        .join(""),
    ).toBe("fresh");
  });

  it("streams tool arguments as fragments that join into the final arguments", async () => {
    const args: JsonObject = { customerId: "c-42", include: ["orders"] };
    const provider = new FakeLlmProvider(scripts.oneTool("crm__lookup", args, "ok"));
    const parts = await collect(provider.stream(request()));
    const fragments = parts.filter((p) => p.type === "tool_call_delta");
    expect(fragments.length).toBeGreaterThan(1);
    expect(JSON.parse(fragments.map((f) => f.argumentsFragment).join(""))).toEqual(args);
    expect(parts.find((p) => p.type === "tool_call")).toMatchObject({ arguments: args });
  });

  it("repeats the last turn forever for the step-limit script", async () => {
    const provider = new FakeLlmProvider(scripts.stepLimit("loop__again"));
    const manySteps = request({
      messages: [
        { role: "user", text: "go" },
        ...Array.from({ length: 12 }, (_, i) => ({
          role: "assistant" as const,
          text: "",
          toolCalls: [{ callId: asCallId(`c${String(i)}`), name: "loop__again", arguments: {} }],
        })),
      ],
    });
    const parts = await collect(provider.stream(manySteps));
    expect(parts.find((p) => p.type === "tool_call")).toMatchObject({ name: "loop__again" });
  });

  it("emits a typed error as the only terminal part for an error turn", async () => {
    const provider = new FakeLlmProvider(
      scripts.providerError({ code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" }),
    );
    const parts = await collect(provider.stream(request()));
    expect(parts).toEqual([
      { type: "error", error: { code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" } },
    ]);
  });

  it("accepts a function that selects the script from the request", async () => {
    const provider = new FakeLlmProvider((req) =>
      req.messages.some((m) => m.role === "user" && m.text === "weather")
        ? scripts.plainAnswer("sunny")
        : scripts.plainAnswer("unknown"),
    );
    const parts = await collect(
      provider.stream(request({ messages: [{ role: "user", text: "weather" }] })),
    );
    expect(
      parts
        .filter((p) => p.type === "text_delta")
        .map((p) => p.text)
        .join(""),
    ).toBe("sunny");
  });
});
