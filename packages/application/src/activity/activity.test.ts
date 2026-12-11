import { scripts } from "@chatbot/adapters-llm/fake";
import { asEndUserId, type ClientEvent, type ClientEventKind } from "@chatbot/domain";
import type { ClientEventLog } from "@chatbot/ports";
import { describe, expect, it } from "vitest";

import { createWorld, tool, type World } from "../testing/world.testkit";

const PAGE = { page: 1, perPage: 100 };

const eventsOf = async (w: World): Promise<readonly ClientEvent[]> =>
  (await w.activity.list({ tenantId: w.tenantId, ...PAGE })).events;

const kindsOf = async (w: World): Promise<readonly ClientEventKind[]> =>
  (await eventsOf(w)).map((e) => e.kind).sort();

describe("activity log: what a person writes", () => {
  it("records a message as a reference to it, never as text", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const conversation = await w.conversation("45");

    const runId = await w.send(conversation, "mi nevera no enfría");

    const [event] = await eventsOf(w);
    const [item] = await w.items(conversation);
    expect(event).toMatchObject({
      kind: "message.received",
      severity: "info",
      tenantId: w.tenantId,
      conversationId: conversation.id,
      runId,
      endUserId: "45",
      itemId: item?.id,
      key: `message.received:${item?.id ?? ""}`,
    });
    expect(JSON.stringify(event)).not.toContain("nevera");
  });

  it("leaves the person out when the company did not say who is talking", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });

    await w.send(await w.conversation(), "hello");

    expect(await eventsOf(w)).toHaveLength(1);
    expect((await eventsOf(w))[0]).not.toHaveProperty("endUserId");
  });
});

describe("activity log: how a run ends", () => {
  it("records a run that completes, with the person it was for", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation("45"), "hello");

    await w.execute(runId);

    expect(await kindsOf(w)).toEqual(["message.received", "run.completed"]);
    expect((await eventsOf(w)).find((e) => e.kind === "run.completed")).toMatchObject({
      severity: "info",
      runId,
      endUserId: asEndUserId("45"),
      key: `run.completed:${runId}`,
    });
  });

  it("records a failed run as an error with its stable code and who has to fix it", async () => {
    const w = createWorld({
      script: scripts.providerError({
        code: "LLM_PROVIDER_UNAVAILABLE",
        message: "5xx",
        fault: "platform",
      }),
    });
    const runId = await w.send(await w.conversation("45"), "hello");

    await w.execute(runId);

    const failed = (await eventsOf(w)).find((e) => e.kind === "run.failed");
    expect(failed).toMatchObject({
      severity: "error",
      runId,
      code: "LLM_PROVIDER_UNAVAILABLE",
      detail: { fault: "platform" },
    });
  });

  it("records a run cancelled before it started", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation("45"), "hello");

    await w.cancel(runId);

    expect((await eventsOf(w)).find((e) => e.kind === "run.cancelled")).toMatchObject({
      severity: "info",
      runId,
      endUserId: "45",
    });
  });

  it("records a run that waits for the person to confirm, naming the skill and not its arguments", async () => {
    const w = createWorld({
      script: scripts.requiresApproval("pay__refund", { amount: 5, card: "4111" }, "Refunded."),
      tools: [tool("pay__refund", { requiresApproval: true })],
      skills: { pay__refund: () => ({ ok: true as const, data: 1 }) },
    });
    const runId = await w.send(await w.conversation("45"), "refund me");

    await w.execute(runId);

    const waiting = (await eventsOf(w)).find((e) => e.kind === "run.requires_action");
    expect(waiting).toMatchObject({ severity: "info", runId, detail: { skill: "pay__refund" } });
    expect(JSON.stringify(waiting)).not.toContain("4111");
  });

  it("does not repeat an event when the same job runs twice", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi") });
    const runId = await w.send(await w.conversation(), "hello");
    await w.execute(runId);
    const before = await eventsOf(w);

    expect(await w.execute(runId)).toMatchObject({ kind: "already_terminal" });

    expect(await eventsOf(w)).toHaveLength(before.length);
  });
});

describe("activity log: a skill that does not answer", () => {
  it("records the failure as a warning with the skill and the code, while the run goes on", async () => {
    const w = createWorld({
      script: scripts.toolThenRecover("crm__lookup", {}, "Sorry, the CRM is down."),
      tools: [tool("crm__lookup")],
      skills: {
        crm__lookup: () => ({
          ok: false as const,
          error: { code: "skill.error.timeout", message: "no answer in 10s" },
        }),
      },
    });
    const runId = await w.send(await w.conversation("45"), "lookup");

    expect(await w.execute(runId)).toEqual({ kind: "completed" });

    const failed = (await eventsOf(w)).find((e) => e.kind === "skill.failed");
    expect(failed).toMatchObject({
      severity: "warn",
      runId,
      endUserId: "45",
      code: "skill.error.timeout",
      detail: { skill: "crm__lookup" },
    });
    expect(await kindsOf(w)).toContain("run.completed");
  });
});

describe("activity log: when it cannot be written", () => {
  const broken: ClientEventLog = {
    append: () => Promise.reject(new Error("db is down")),
    list: () => Promise.resolve({ events: [], total: 0 }),
  };

  it("never fails the message or the run, and says so in the technical log", async () => {
    const w = createWorld({ script: scripts.plainAnswer("hi"), activityLog: broken });

    const runId = await w.send(await w.conversation(), "hello");
    expect(await w.execute(runId)).toEqual({ kind: "completed" });

    const warned = w.logger.lines.filter((l) => l.message === "activity.append.failed");
    expect(warned.length).toBeGreaterThan(0);
    expect(JSON.stringify(warned)).not.toContain("db is down");
  });
});
