import {
  asCallId,
  asConversationId,
  asInstant,
  asItemId,
  asRunId,
  asTenantId,
  type Item,
} from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import { buildContext, estimateTokens } from "./context-window";

let n = 0;
const base = () => {
  n += 1;
  return {
    id: asItemId(`i${String(n)}`),
    tenantId: asTenantId("t"),
    conversationId: asConversationId("c"),
    runId: asRunId("r"),
    sequence: n,
    key: `k${String(n)}`,
    createdAt: asInstant(1),
  };
};
const user = (text: string): Item => ({ ...base(), type: "user_message", text });
const assistant = (text: string): Item => ({
  ...base(),
  type: "assistant_message",
  parts: [{ type: "text", text }],
});
const call = (id: string, skill = "a__b"): Item => ({
  ...base(),
  type: "tool_call",
  callId: asCallId(id),
  skill,
  arguments: { q: 1 },
});
const result = (id: string, data: unknown): Item => ({
  ...base(),
  type: "tool_result",
  callId: asCallId(id),
  outcome: { kind: "data", data: data as never },
});

const budget = { contextWindowTokens: 10_000, reserveTokens: 1_000, maxToolOutputChars: 200 };

describe("buildContext", () => {
  it("maps items to messages: tool calls join the assistant turn, results follow as tool messages", () => {
    const items = [
      user("hi"),
      call("c1"),
      call("c2"),
      result("c1", 1),
      result("c2", 2),
      assistant("done"),
    ];
    const current = items[0];
    const out = buildContext({
      system: "s",
      tools: [],
      items,
      currentUserItemId: current?.id ?? asItemId("x"),
      budget,
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.messages.map((m) => m.role)).toEqual([
      "user",
      "assistant",
      "tool",
      "tool",
      "assistant",
    ]);
    expect(out.value.messages[1]).toMatchObject({
      toolCalls: [{ name: "a__b" }, { name: "a__b" }],
    });
    expect(out.value.messages[2]).toMatchObject({ name: "a__b", content: "1", isError: false });
    expect(out.value.droppedItems).toBe(0);
  });

  it("renders a tool error as an error message with its stable code", () => {
    const err: Item = {
      ...base(),
      type: "tool_result",
      callId: asCallId("c1"),
      outcome: { kind: "error", error: { code: "skill.error.timeout", message: "slow" } },
    };
    const u = user("hi");
    const out = buildContext({
      system: "s",
      tools: [],
      items: [u, call("c1"), err],
      currentUserItemId: u.id,
      budget,
    });
    if (!out.ok) throw new Error("expected ok");
    const tool = out.value.messages.at(-1);
    expect(tool).toMatchObject({ role: "tool", isError: true });
    expect(tool && "content" in tool && tool.content).toContain("skill.error.timeout");
  });

  it("falls back to text for card and options parts", () => {
    const u = user("hi");
    const rich: Item = {
      ...base(),
      type: "assistant_message",
      parts: [
        { type: "card", title: "Order", body: "Shipped" },
        { type: "options", prompt: "Pick", options: [{ id: "a", label: "A" }] },
      ],
    };
    const next = user("again");
    const out = buildContext({
      system: "s",
      tools: [],
      items: [u, rich, next],
      currentUserItemId: next.id,
      budget,
    });
    if (!out.ok) throw new Error("expected ok");
    expect(out.value.messages[1]).toMatchObject({
      role: "assistant",
      text: expect.stringContaining("Shipped") as string,
    });
  });

  it("skips system events and replays reasoning on the assistant turn", () => {
    const u = user("hi");
    const reasoning: Item = { ...base(), type: "reasoning", provider: "fake", payload: { x: 1 } };
    const sys: Item = { ...base(), type: "system_event", event: "compaction", details: {} };
    const out = buildContext({
      system: "s",
      tools: [],
      items: [u, sys, reasoning, assistant("a")],
      currentUserItemId: u.id,
      budget,
    });
    if (!out.ok) throw new Error("expected ok");
    expect(out.value.messages).toHaveLength(2);
    expect(out.value.messages[1]).toMatchObject({
      reasoning: [{ provider: "fake", payload: { x: 1 } }],
    });
  });

  it("truncates a large tool output with a notice", () => {
    const u = user("hi");
    const out = buildContext({
      system: "s",
      tools: [],
      items: [u, call("c1"), result("c1", "x".repeat(1_000))],
      currentUserItemId: u.id,
      budget,
    });
    if (!out.ok) throw new Error("expected ok");
    const tool = out.value.messages.at(-1);
    const content = tool && "content" in tool ? tool.content : "";
    expect(content.length).toBeLessThan(400);
    expect(content).toContain("[truncated");
    expect(out.value.truncatedToolOutputs).toBe(1);
  });

  it("drops the oldest whole turns first and always keeps the current message", () => {
    const old1 = [user("old one " + "a".repeat(2_000)), assistant("answer")];
    const old2 = [
      user("old two " + "b".repeat(2_000)),
      call("c1"),
      result("c1", 1),
      assistant("answer"),
    ];
    const current = user("now");
    const out = buildContext({
      system: "s",
      tools: [],
      items: [...old1, ...old2, current],
      currentUserItemId: current.id,
      budget: { contextWindowTokens: 1_300, reserveTokens: 300, maxToolOutputChars: 200 },
    });
    if (!out.ok) throw new Error("expected ok");
    expect(out.value.messages.at(-1)).toMatchObject({ role: "user", text: "now" });
    expect(out.value.droppedItems).toBe(2);
    // Never an orphan tool message at the start of the window.
    expect(out.value.messages[0]?.role).toBe("user");
    expect(out.value.estimatedTokens).toBeLessThanOrEqual(1_000);
  });

  it("fails as too_large when the current turn alone does not fit", () => {
    const current = user("x".repeat(8_000));
    const out = buildContext({
      system: "s",
      tools: [],
      items: [current],
      currentUserItemId: current.id,
      budget: { contextWindowTokens: 1_000, reserveTokens: 100, maxToolOutputChars: 200 },
    });
    expect(out.ok).toBe(false);
  });

  it("estimates roughly four characters per token", () => {
    expect(estimateTokens("a".repeat(400))).toBe(100);
  });
});
