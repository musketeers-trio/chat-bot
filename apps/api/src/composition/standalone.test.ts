/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- res.json() is untyped by design */
import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import { asBotVersionId, asTenantId } from "@chatbot/domain";
import {
  InMemoryClientEventLog,
  InMemoryPersistence,
  RecordingLogger,
  uuidFor,
  waitFor,
} from "@chatbot/ports/testing";
import { afterEach, describe, expect, it } from "vitest";

import { createStandalone, type StandaloneRuntime } from "./standalone";

const API_KEY = "standalone-test-key-0123456789";
const auth = { authorization: `Bearer ${API_KEY}` };

let runtime: StandaloneRuntime | undefined;
afterEach(async () => {
  await runtime?.stop();
  runtime = undefined;
});

function build(
  script = scripts.plainAnswer("Hello from standalone"),
  activityLog?: InMemoryClientEventLog,
) {
  let counter = 0;
  runtime = createStandalone({
    persistence: new InMemoryPersistence(),
    llm: new FakeLlmProvider(script),
    model: "fake-model",
    systemPrompt: "Be brief.",
    clock: { now: () => Date.now() as never },
    ids: {
      next: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
      },
    },
    logger: new RecordingLogger(),
    ...(activityLog === undefined ? {} : { activityLog }),
    config: {
      apiKey: API_KEY,
      tenantId: asTenantId(uuidFor("t")),
      botVersionId: asBotVersionId(uuidFor("b")),
      corsOrigins: [],
      sseHeartbeatMs: 10_000,
    },
  });
  return runtime;
}

async function converse(app: StandaloneRuntime["app"], text: string) {
  const conv = await app.inject({ method: "POST", url: "/api/v1/conversations", headers: auth });
  const conversationId = (conv.json() as { data: { id: string } }).data.id;
  const sent = await app.inject({
    method: "POST",
    url: `/api/v1/conversations/${conversationId}/messages`,
    headers: auth,
    payload: { text },
  });
  const runId = (sent.json() as { data: { run: { id: string } } }).data.run.id;
  return { conversationId, runId };
}

const statusOf = async (app: StandaloneRuntime["app"], runId: string) =>
  (
    (await app.inject({ method: "GET", url: `/api/v1/runs/${runId}`, headers: auth })).json() as {
      data: { status: string; error: { code: string } | null };
    }
  ).data;

describe("standalone runtime: API and worker in one process, no Redis", () => {
  it("answers a message with no separate worker, and keeps the reply in the history", async () => {
    const { app } = build();
    const { conversationId, runId } = await converse(app, "hi");
    await waitFor(async () => (await statusOf(app, runId)).status === "completed", 5_000);

    const history = await app.inject({
      method: "GET",
      url: `/api/v1/conversations/${conversationId}/messages`,
      headers: auth,
    });
    const messages = (history.json() as { data: { role: string; parts: { text: string }[] }[] })
      .data;
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(messages[1]?.parts[0]?.text).toBe("Hello from standalone");
  });

  it("streams the run's events through the in-memory bus, ending with done", async () => {
    const { app } = build();
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    const { runId } = await converse(app, "hi");
    const res = await fetch(
      `http://127.0.0.1:${String(address.port)}/api/v1/runs/${runId}/events`,
      {
        headers: auth,
      },
    );
    const text = await res.text();
    const events = [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1]);
    expect(events[0]).toBe("run.created");
    expect(events).toContain("message.delta");
    expect(events.at(-1)).toBe("done");
  });

  it("reports a model failure as a failed run with its error code", async () => {
    const { app } = build(
      scripts.providerError({ code: "LLM_KEY_INVALID", message: "bad key", fault: "tenant" }),
    );
    const { runId } = await converse(app, "hi");
    await waitFor(async () => (await statusOf(app, runId)).status === "failed", 5_000);
    expect((await statusOf(app, runId)).error?.code).toBe("LLM_KEY_INVALID");
  });

  it("handles several messages one after another", async () => {
    const { app } = build();
    const first = await converse(app, "one");
    const second = await converse(app, "two");
    await waitFor(async () => {
      const a = await statusOf(app, first.runId);
      const b = await statusOf(app, second.runId);
      return a.status === "completed" && b.status === "completed";
    }, 5_000);
  });

  it("writes the activity log: the message when it arrives and how the run ended", async () => {
    const log = new InMemoryClientEventLog();
    const { app } = build(undefined, log);
    const { runId } = await converse(app, "hi");
    const kinds = async () =>
      (await log.list({ page: 1, perPage: 50 })).events.map((e) => e.kind).sort();

    await waitFor(async () => (await kinds()).length === 2, 5_000);

    expect(await kinds()).toEqual(["message.received", "run.completed"]);
    expect((await statusOf(app, runId)).status).toBe("completed");
  });

  it("stops cleanly", async () => {
    const running = build();
    await expect(running.stop()).resolves.toBeUndefined();
    runtime = undefined;
  });
});
