import { asCallId, type Item } from "@chatbot/domain";
import { describe, expect, it } from "vitest";

import { itemsToMessages } from "./items-to-messages";

let sequence = 0;
const item = (body: Record<string, unknown>): Item =>
  ({ id: `i${String(sequence)}`, sequence: (sequence += 1), ...body }) as unknown as Item;
const summary = (items: readonly Item[]) =>
  itemsToMessages(items).map((m) => [m.role, m.content.map((b) => b.type)]);

describe("the model's view of a conversation, rebuilt from its items", () => {
  it("turns the messages of both sides into turns", () => {
    const messages = itemsToMessages([
      item({ type: "user_message", text: "hola" }),
      item({ type: "assistant_message", parts: [{ type: "text", text: "buenas" }] }),
    ]);

    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[1]?.content[0]).toMatchObject({ type: "textBlock", text: "buenas" });
  });

  it("pairs a tool call with its result, and groups parallel calls into one turn", () => {
    const a = asCallId("call-a");
    const b = asCallId("call-b");
    const result = summary([
      item({ type: "user_message", text: "haz dos cosas" }),
      item({ type: "tool_call", callId: a, skill: "crm__one", arguments: {} }),
      item({ type: "tool_call", callId: b, skill: "crm__two", arguments: { x: 1 } }),
      item({ type: "tool_result", callId: a, outcome: { kind: "data", data: { ok: true } } }),
      item({
        type: "tool_result",
        callId: b,
        outcome: { kind: "error", error: { code: "skill.error.http", message: "502" } },
      }),
      item({ type: "assistant_message", parts: [{ type: "text", text: "listo" }] }),
    ]);

    expect(result).toEqual([
      ["user", ["textBlock"]],
      ["assistant", ["toolUseBlock", "toolUseBlock"]],
      ["user", ["toolResultBlock", "toolResultBlock"]],
      ["assistant", ["textBlock"]],
    ]);
  });

  it("marks a failed tool as an error result the model reads as data", () => {
    const call = asCallId("call-a");
    const messages = itemsToMessages([
      item({ type: "tool_call", callId: call, skill: "crm__one", arguments: {} }),
      item({
        type: "tool_result",
        callId: call,
        outcome: { kind: "error", error: { code: "skill.error.http", message: "502" } },
      }),
    ]);

    const block = messages[1]?.content[0];
    expect(block).toMatchObject({ type: "toolResultBlock", status: "error", toolUseId: "call-a" });
  });

  it("leaves out a call that never got a result, which no provider accepts", () => {
    const result = summary([
      item({ type: "user_message", text: "crea" }),
      item({ type: "tool_call", callId: asCallId("lonely"), skill: "crm__create", arguments: {} }),
    ]);

    expect(result).toEqual([["user", ["textBlock"]]]);
  });

  it("merges neighbours of the same side and ignores what the model never saw", () => {
    const result = summary([
      item({ type: "assistant_message", parts: [{ type: "text", text: "respuesta del bot" }] }),
      item({ type: "assistant_message", parts: [{ type: "text", text: "una persona escribe" }] }),
      item({ type: "system_event", event: "compaction", details: {} }),
      item({ type: "reasoning", provider: "x", payload: {} }),
      item({ type: "user_message", text: "gracias" }),
    ]);

    expect(result).toEqual([
      ["assistant", ["textBlock", "textBlock"]],
      ["user", ["textBlock"]],
    ]);
  });
});
