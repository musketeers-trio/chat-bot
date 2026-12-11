import { scripts } from "@chatbot/adapters-llm/fake";
import {
  asBotVersionId,
  asConversationId,
  asEndUserId,
  asRunId,
  asTenantId,
  type Item,
} from "@chatbot/domain";
import type { RunQueue } from "@chatbot/ports";
import { describe, expect, it } from "vitest";

import { createWorld, tool } from "../testing/world.testkit";
import { handleMessage } from "./handle-message";
import { startConversation } from "./start-conversation";

const world = () => createWorld({ script: scripts.plainAnswer("hi there"), tools: [tool("a__b")] });

describe("startConversation", () => {
  it("creates a conversation pinned to the bot version, in bot status", async () => {
    const w = world();
    const conversation = await w.conversation();
    expect(conversation).toMatchObject({
      tenantId: w.tenantId,
      status: "bot",
      botVersionId: "bot-v1",
    });
    const stored = await w.persistence.withTenant(w.tenantId, (r) =>
      r.conversations.get(conversation.id),
    );
    expect(stored).toEqual(conversation);
  });

  it("remembers who is talking when the company says so, and nobody when it does not", async () => {
    const w = world();
    const ana = await startConversation(
      { persistence: w.persistence, clock: w.clock, ids: w.ids },
      {
        tenantId: w.tenantId,
        botVersionId: asBotVersionId("bot-v1"),
        endUserId: asEndUserId("45"),
      },
    );
    expect(ana).toMatchObject({ ok: true, value: { endUserId: "45" } });
    expect(await w.conversation()).not.toHaveProperty("endUserId");
  });
});

describe("handleMessage", () => {
  it("stores the user message, creates a queued run pinned to the bot version and enqueues it", async () => {
    const w = world();
    const conversation = await w.conversation();
    const runId = await w.send(conversation, "hello");

    const run = await w.run(runId);
    expect(run).toMatchObject({
      status: "queued",
      conversationId: conversation.id,
      botVersionId: conversation.botVersionId,
      cancelRequested: false,
    });
    const items = await w.items(conversation);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "user_message", text: "hello", sequence: 1, runId });
    expect(run?.triggerItemId).toBe(items[0]?.id);
    expect(w.queue.pending).toBe(1);
  });

  it("answers with the run id and queued status without calling the model", async () => {
    const w = world();
    const conversation = await w.conversation();
    const result = await handleMessage(
      { persistence: w.persistence, queue: w.queue, clock: w.clock, ids: w.ids },
      { tenantId: w.tenantId, conversationId: conversation.id, text: "hello" },
    );
    expect(result).toMatchObject({
      ok: true,
      value: { status: "queued", conversationId: conversation.id },
    });
    expect(w.llmCalls).toBe(0);
  });

  it("puts only ids in the job, never message content", async () => {
    const w = world();
    const jobs: unknown[] = [];
    const spy: RunQueue = {
      enqueue: (job) => {
        jobs.push(job);
        return Promise.resolve();
      },
      remove: () => Promise.resolve(false),
    };
    const conversation = await w.conversation();
    await handleMessage(
      { persistence: w.persistence, queue: spy, clock: w.clock, ids: w.ids },
      { tenantId: w.tenantId, conversationId: conversation.id, text: "secret text" },
    );
    expect(Object.keys(jobs[0] as object).sort()).toEqual(["runId", "tenantId"]);
    expect(JSON.stringify(jobs)).not.toContain("secret text");
  });

  it("rejects an empty message with VALIDATION_FAILED and creates nothing", async () => {
    const w = world();
    const conversation = await w.conversation();
    const result = await handleMessage(
      { persistence: w.persistence, queue: w.queue, clock: w.clock, ids: w.ids },
      { tenantId: w.tenantId, conversationId: conversation.id, text: "   " },
    );
    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(await w.items(conversation)).toEqual([]);
    expect(w.queue.pending).toBe(0);
  });

  it("answers RESOURCE_NOT_FOUND for an unknown conversation and for another tenant's", async () => {
    const w = world();
    const conversation = await w.conversation();
    const deps = { persistence: w.persistence, queue: w.queue, clock: w.clock, ids: w.ids };
    const unknown = await handleMessage(deps, {
      tenantId: w.tenantId,
      conversationId: asConversationId("nope"),
      text: "hi",
    });
    const crossTenant = await handleMessage(deps, {
      tenantId: asTenantId("tenant-b"),
      conversationId: conversation.id,
      text: "hi",
    });
    expect(unknown).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(crossTenant).toEqual(unknown);
  });

  it("creates no orphan run or item when the queue is unavailable", async () => {
    const w = world();
    const conversation = await w.conversation();
    const broken: RunQueue = {
      enqueue: () => Promise.reject(new Error("redis down")),
      remove: () => Promise.resolve(false),
    };
    const result = await handleMessage(
      { persistence: w.persistence, queue: broken, clock: w.clock, ids: w.ids },
      { tenantId: w.tenantId, conversationId: conversation.id, text: "hello" },
    );
    expect(result).toMatchObject({
      ok: false,
      error: { code: "INTERNAL_ERROR", fault: "platform" },
    });
    expect(await w.items(conversation)).toEqual([]);
    const probe = await w.persistence.withTenant(w.tenantId, (r) => r.runs.get(asRunId("id-3")));
    expect(probe).toBeUndefined();
  });

  it("numbers the log across messages", async () => {
    const w = world();
    const conversation = await w.conversation();
    await w.send(conversation, "one");
    await w.send(conversation, "two");
    const items: readonly Item[] = await w.items(conversation);
    expect(items.map((i) => i.sequence)).toEqual([1, 2]);
  });
});
