import { describe, expect, it } from "vitest";

import { asCallId, asConversationId, asItemId, asRunId, asTenantId } from "../shared/ids";
import { asInstant } from "../shared/time";
import { ITEM_TYPES, itemToJson, parseItemJson, type Item } from "./item";

const common = {
  id: asItemId("item-1"),
  tenantId: asTenantId("tenant-1"),
  conversationId: asConversationId("conv-1"),
  runId: asRunId("run-1"),
  sequence: 1,
  key: "k",
  createdAt: asInstant(5),
};

const userMessage: Item = { ...common, type: "user_message", text: "hello" };

const samples: Item[] = [
  userMessage,
  {
    ...common,
    type: "assistant_message",
    parts: [
      { type: "text", text: "hi" },
      { type: "card", title: "T", body: "B", actions: [{ id: "a", label: "A" }] },
      { type: "options", prompt: "Pick", options: [{ id: "x", label: "X" }] },
    ],
  },
  {
    ...common,
    type: "tool_call",
    callId: asCallId("c1"),
    skill: "crm__lookup",
    arguments: { id: 1 },
  },
  {
    ...common,
    type: "tool_result",
    callId: asCallId("c1"),
    outcome: { kind: "data", data: { ok: [1] } },
  },
  {
    ...common,
    type: "tool_result",
    callId: asCallId("c2"),
    outcome: { kind: "error", error: { code: "skill.error.timeout", message: "slow" } },
  },
  { ...common, type: "reasoning", provider: "fake", payload: { opaque: true } },
  { ...common, type: "system_event", event: "compaction", details: { dropped: 3 } },
];

describe("item log", () => {
  it("covers every item type documented in run-lifecycle.md", () => {
    expect([...ITEM_TYPES].sort()).toEqual(
      [
        "assistant_message",
        "reasoning",
        "system_event",
        "tool_call",
        "tool_result",
        "user_message",
      ].sort(),
    );
    expect(new Set(samples.map((s) => s.type))).toEqual(new Set(ITEM_TYPES));
  });

  it.each(samples.map((s, i) => [i, s] as const))(
    "round-trips sample %i without loss",
    (_i, item) => {
      const json = itemToJson(item);
      const parsed = parseItemJson(JSON.parse(JSON.stringify(json)) as unknown);
      expect(parsed).toEqual({ ok: true, value: item });
    },
  );

  it("rejects unknown item types as a value, not an exception", () => {
    const result = parseItemJson({ ...itemToJson(userMessage), type: "mystery" });
    expect(result.ok).toBe(false);
  });
});
