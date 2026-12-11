/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion -- res.json() is untyped by design */
import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import { createActivityRecorder, executeRun, type RunEngineDeps } from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, asBotVersionId, asRunId, asTenantId } from "@chatbot/domain";
import {
  FakeClock,
  FakeDigest,
  FakeSkillExecutor,
  InMemoryClientEventLog,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  InMemoryRunQueue,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  uuidFor,
  waitFor,
} from "@chatbot/ports/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app";

const API_KEY = "test-api-key-0123456789";
const tenantId = asTenantId(uuidFor("mvp-tenant"));
const botVersionId = asBotVersionId(uuidFor("mvp-bot"));
const ORIGIN = "https://app.example.com";
const auth = { authorization: `Bearer ${API_KEY}` };

function setup(script = scripts.plainAnswer("Hello from the bot"), sseHeartbeatMs = 10_000) {
  const clock = new FakeClock();
  let counter = 0;
  const uuids = {
    next: () => {
      counter += 1;
      return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
    },
  };
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const queue = new InMemoryRunQueue();
  const activityLog = new InMemoryClientEventLog();
  let eventCounter = 0;
  const activity = createActivityRecorder({
    log: activityLog,
    persistence,
    clock,
    // Its own sequence, so recording never shifts the ids the other tests read.
    ids: { next: () => uuidFor(`event-${String((eventCounter += 1))}`) },
  });
  const configurations = new InMemoryRunConfigurationSource();
  configurations.set({ botVersionId, systemPrompt: "s", model: "fake-model", tools: [] });
  const engine: RunEngineDeps = {
    persistence,
    llm: new FakeLlmProvider(script),
    skills: new FakeSkillExecutor({}),
    digest: new FakeDigest(),
    events,
    configurations,
    clock,
    ids: uuids,
    tracer: new RecordingTracer(),
    meter: new RecordingMeter(),
    logger: new RecordingLogger(),
    limits: DEFAULT_RUN_LIMITS,
  };
  const app = buildApp({
    persistence,
    queue,
    events,
    clock,
    ids: uuids,
    logger: new RecordingLogger(),
    activity,
    config: { apiKey: API_KEY, tenantId, botVersionId, corsOrigins: [ORIGIN], sseHeartbeatMs },
  });
  const runJob = (runId: string) => executeRun(engine, { tenantId, runId: asRunId(runId) });
  return { app, engine, events, persistence, queue, runJob, activityLog };
}

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function newConversation(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: "POST", url: "/api/v1/conversations", headers: auth });
  return (res.json() as { data: { id: string } }).data.id;
}
async function newRun(app: FastifyInstance, conversationId: string, text = "hi"): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: `/api/v1/conversations/${conversationId}/messages`,
    headers: auth,
    payload: { text },
  });
  return (res.json() as { data: { run: { id: string } } }).data.run.id;
}

describe("envelope, ids and auth", () => {
  it("answers health without auth, in the envelope with a request id", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: { "x-request-id": "req-abc-1" },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { status: "ok" }, meta: { request_id: "req-abc-1" } });
    expect(res.headers["x-request-id"]).toBe("req-abc-1");
  });

  it("generates a request id when none is sent or the sent one is unusable", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: { "x-request-id": "bad id with spaces" },
    });
    const id = (res.json() as { meta: { request_id: string } }).meta.request_id;
    expect(id).toMatch(/^[A-Za-z0-9-]{8,}$/);
  });

  it("gives the same 401 for a missing, malformed or wrong key, with the error envelope", async () => {
    const { app } = setup();
    const answers = await Promise.all([
      app.inject({ method: "POST", url: "/api/v1/conversations" }),
      app.inject({
        method: "POST",
        url: "/api/v1/conversations",
        headers: { authorization: "Basic abc" },
      }),
      app.inject({
        method: "POST",
        url: "/api/v1/conversations",
        headers: { authorization: "Bearer wrong-key" },
      }),
    ]);
    for (const res of answers) {
      expect(res.statusCode).toBe(401);
      expect(res.json()).toMatchObject({
        error: { code: "UNAUTHENTICATED", message: expect.any(String) as string, details: {} },
        meta: { request_id: expect.any(String) as string },
      });
    }
    const bodies = answers.map((r) => JSON.stringify((r.json() as { error: unknown }).error));
    expect(new Set(bodies).size).toBe(1);
  });

  it("answers an unknown route with a 404 envelope (request id present)", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "GET", url: "/api/v1/nope", headers: auth });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      error: { code: "RESOURCE_NOT_FOUND" },
      meta: { request_id: expect.any(String) as string },
    });
  });

  it("answers a malformed JSON body as VALIDATION_FAILED (422)", async () => {
    const { app } = setup();
    const id = await newConversation(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      headers: { ...auth, "content-type": "application/json" },
      payload: "{not json",
    });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ error: { code: "VALIDATION_FAILED" } });
  });
});

describe("CORS", () => {
  it("allows a configured origin, answers its preflight, and exposes the request id", async () => {
    const { app } = setup();
    const pre = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/conversations",
      headers: { origin: ORIGIN, "access-control-request-method": "POST" },
    });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(String(pre.headers["access-control-allow-headers"]).toLowerCase()).toContain(
      "authorization",
    );
    expect(String(pre.headers["access-control-allow-headers"]).toLowerCase()).toContain(
      "last-event-id",
    );
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: { origin: ORIGIN },
    });
    expect(res.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(res.headers["access-control-expose-headers"]).toContain("X-Request-Id");
    expect(res.headers.vary).toContain("Origin");
  });

  it("sends no CORS headers to an origin that is not configured", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "GET",
      url: "/api/v1/health",
      headers: { origin: "https://evil.example" },
    });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
});

describe("conversations and messages", () => {
  it("creates a conversation (201)", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "POST", url: "/api/v1/conversations", headers: auth });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      data: {
        id: expect.any(String) as string,
        status: "bot",
        created_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
      },
    });
  });

  it("accepts a message with 202, a queued run, and enqueues it without calling the model", async () => {
    const { app, queue } = setup();
    const id = await newConversation(app);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/conversations/${id}/messages`,
      headers: auth,
      payload: { text: "hello" },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({
      data: {
        run: { id: expect.any(String) as string, status: "queued", conversation_id: id },
        message: { id: expect.any(String) as string },
      },
    });
    expect(queue.pending).toBe(1);
  });

  it.each([[{}], [{ text: "" }], [{ text: "   " }], [{ text: 5 }], [{ text: "x".repeat(8001) }]])(
    "rejects an invalid body %j with 422 and the failing field",
    async (payload) => {
      const { app } = setup();
      const id = await newConversation(app);
      const res = await app.inject({
        method: "POST",
        url: `/api/v1/conversations/${id}/messages`,
        headers: auth,
        payload,
      });
      expect(res.statusCode).toBe(422);
      expect(res.json()).toMatchObject({
        error: { code: "VALIDATION_FAILED", details: { fields: ["text"] } },
      });
    },
  );

  it("answers 404 for an unknown conversation", async () => {
    const { app } = setup();
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/conversations/${uuidFor("nope")}/messages`,
      headers: auth,
      payload: { text: "hi" },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: "RESOURCE_NOT_FOUND" } });
  });

  it("answers 404, not 500, for an id that is not a uuid", async () => {
    const { app } = setup();
    const res = await app.inject({ method: "GET", url: "/api/v1/runs/not-a-uuid", headers: auth });
    expect(res.statusCode).toBe(404);
  });

  it("lists only user and assistant messages, in order, as typed parts", async () => {
    const { app, runJob } = setup(scripts.plainAnswer("Hello from the bot"));
    const id = await newConversation(app);
    const runId = await newRun(app, id, "hi there");
    await runJob(runId);
    const res = await app.inject({
      method: "GET",
      url: `/api/v1/conversations/${id}/messages`,
      headers: auth,
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: { id: string; role: string; parts: unknown[]; created_at: string }[];
    };
    expect(body.data.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(body.data[0]?.parts).toEqual([{ type: "text", text: "hi there" }]);
    expect(body.data[1]?.parts).toEqual([{ type: "text", text: "Hello from the bot" }]);
  });
});

describe("runs", () => {
  it("shows a run's status through its life", async () => {
    const { app, runJob } = setup();
    const runId = await newRun(app, await newConversation(app));
    const before = await app.inject({ method: "GET", url: `/api/v1/runs/${runId}`, headers: auth });
    expect(before.json()).toMatchObject({ data: { id: runId, status: "queued", error: null } });
    await runJob(runId);
    const after = await app.inject({ method: "GET", url: `/api/v1/runs/${runId}`, headers: auth });
    expect(after.json()).toMatchObject({ data: { status: "completed", error: null } });
  });

  it("exposes a failed run's error object", async () => {
    const { app, runJob } = setup(
      scripts.providerError({ code: "LLM_QUOTA_EXCEEDED", message: "quota", fault: "tenant" }),
    );
    const runId = await newRun(app, await newConversation(app));
    await runJob(runId);
    const res = await app.inject({ method: "GET", url: `/api/v1/runs/${runId}`, headers: auth });
    expect(res.json()).toMatchObject({
      data: { status: "failed", error: { code: "LLM_QUOTA_EXCEEDED", message: "quota" } },
    });
  });

  it("cancels a queued run and returns it; cancel on a terminal run is a no-op", async () => {
    const { app, runJob } = setup();
    const conversation = await newConversation(app);
    const queued = await newRun(app, conversation);
    const cancelled = await app.inject({
      method: "POST",
      url: `/api/v1/runs/${queued}/cancel`,
      headers: auth,
    });
    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json()).toMatchObject({ data: { id: queued, status: "cancelled" } });

    const done = await newRun(app, conversation);
    await runJob(done);
    const noop = await app.inject({
      method: "POST",
      url: `/api/v1/runs/${done}/cancel`,
      headers: auth,
    });
    expect(noop.json()).toMatchObject({ data: { status: "completed" } });
  });

  it("answers 404 for cancel and get of an unknown run", async () => {
    const { app } = setup();
    const id = uuidFor("ghost");
    expect(
      (await app.inject({ method: "POST", url: `/api/v1/runs/${id}/cancel`, headers: auth }))
        .statusCode,
    ).toBe(404);
    expect(
      (await app.inject({ method: "GET", url: `/api/v1/runs/${id}`, headers: auth })).statusCode,
    ).toBe(404);
  });
});

describe("events (SSE)", () => {
  async function listen(app: FastifyInstance): Promise<string> {
    open = app;
    await app.listen({ port: 0, host: "127.0.0.1" });
    const address = app.server.address();
    if (address === null || typeof address === "string") throw new Error("no address");
    return `http://127.0.0.1:${String(address.port)}`;
  }

  async function readAll(
    res: Response,
  ): Promise<{ id: number; event: string; data: Record<string, unknown> }[]> {
    const text = await res.text();
    return text
      .split("\n\n")
      .filter((block) => block.includes("event:"))
      .map((block) => {
        const field = (name: string) =>
          block
            .split("\n")
            .find((l) => l.startsWith(`${name}:`))
            ?.slice(name.length + 1)
            .trim() ?? "";
        return {
          id: Number(field("id")),
          event: field("event"),
          data: JSON.parse(field("data")) as Record<string, unknown>,
        };
      });
  }

  it("replays a finished run in id order, ending with done, as text/event-stream", async () => {
    const { app, runJob } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    await runJob(runId);
    const res = await fetch(`${base}/api/v1/runs/${runId}/events`, { headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("cache-control")).toContain("no-cache");
    const events = await readAll(res);
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
    expect(events.map((e) => e.event)).toEqual([
      "run.created",
      "run.step.started",
      "message.delta",
      "message.delta",
      "message.delta",
      "message.delta",
      "run.step.completed",
      "usage",
      "run.completed",
      "done",
    ]);
    expect(
      events
        .filter((e) => e.event === "message.delta")
        .map((e) => e.data["text"])
        .join(""),
    ).toBe("Hello from the bot");
    expect(events[1]?.data).toEqual({ type: "run.step.started", step_index: 0 });
    expect(events.find((e) => e.event === "usage")?.data).toMatchObject({
      usage: { input_tokens: expect.any(Number) as number },
    });
  });

  it("resumes after Last-Event-ID without losing or repeating events", async () => {
    const { app, runJob } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    await runJob(runId);
    const all = await readAll(
      await fetch(`${base}/api/v1/runs/${runId}/events`, { headers: auth }),
    );
    const resumed = await readAll(
      await fetch(`${base}/api/v1/runs/${runId}/events`, {
        headers: { ...auth, "last-event-id": "4" },
      }),
    );
    expect(resumed.map((e) => e.id)).toEqual(all.slice(4).map((e) => e.id));
  });

  it("follows live: events sent while the stream is open arrive, then it ends at done", async () => {
    const { app, runJob } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    const pending = fetch(`${base}/api/v1/runs/${runId}/events`, { headers: auth }).then(readAll);
    await new Promise((r) => setTimeout(r, 100));
    await runJob(runId);
    const events = await pending;
    expect(events.at(-1)?.event).toBe("done");
    expect(events[0]?.event).toBe("run.created");
  });

  it("answers 204 for a finished run with no stream left, and 404 for an unknown run", async () => {
    const { app, persistence } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    await persistence.withTenant(tenantId, async (r) => {
      await r.runs.transition(asRunId(runId), "queued", "cancel");
    });
    const res = await fetch(`${base}/api/v1/runs/${runId}/events`, { headers: auth });
    expect(res.status).toBe(204);
    const unknown = await fetch(`${base}/api/v1/runs/${uuidFor("x")}/events`, { headers: auth });
    expect(unknown.status).toBe(404);
  });

  it("requires auth on the stream", async () => {
    const { app } = setup();
    const base = await listen(app);
    const res = await fetch(`${base}/api/v1/runs/${uuidFor("x")}/events`);
    expect(res.status).toBe(401);
  });

  it("does not cancel the run when the client disconnects", async () => {
    const { app, persistence } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/runs/${runId}/events`, {
      headers: auth,
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    controller.abort();
    await new Promise((r) => setTimeout(r, 200));
    const run = await persistence.withTenant(tenantId, (r) => r.runs.get(asRunId(runId)));
    expect(run?.status).toBe("queued");
    expect(run?.cancelRequested).toBe(false);
  });

  it("records a stream the client dropped before the run ended, naming the run", async () => {
    const { app, activityLog } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/runs/${runId}/events`, {
      headers: auth,
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    controller.abort();

    const dropped = async () =>
      (await activityLog.list({ page: 1, perPage: 50 })).events.find(
        (e) => e.kind === "stream.disconnected",
      );
    await waitFor(async () => (await dropped()) !== undefined, 2_000);

    expect(await dropped()).toMatchObject({
      severity: "warn",
      tenantId,
      runId,
      detail: { last_event_id: 0 },
    });
  });

  it("records nothing when the stream ends on its own at done", async () => {
    const { app, runJob, activityLog } = setup();
    const base = await listen(app);
    const runId = await newRun(app, await newConversation(app));
    await runJob(runId);

    const events = await readAll(
      await fetch(`${base}/api/v1/runs/${runId}/events`, { headers: auth }),
    );
    await new Promise((r) => setTimeout(r, 100));

    expect(events.at(-1)?.event).toBe("done");
    const kinds = (await activityLog.list({ page: 1, perPage: 50 })).events.map((e) => e.kind);
    expect(kinds).not.toContain("stream.disconnected");
  });

  it("sends a heartbeat comment while idle", async () => {
    const { app: quick } = setup(undefined, 30);
    const base = await listen(quick);
    const conv = await quick.inject({
      method: "POST",
      url: "/api/v1/conversations",
      headers: auth,
    });
    const cid = (conv.json() as { data: { id: string } }).data.id;
    const run = await quick.inject({
      method: "POST",
      url: `/api/v1/conversations/${cid}/messages`,
      headers: auth,
      payload: { text: "hi" },
    });
    const runId = (run.json() as { data: { run: { id: string } } }).data.run.id;
    const controller = new AbortController();
    const res = await fetch(`${base}/api/v1/runs/${runId}/events`, {
      headers: auth,
      signal: controller.signal,
    });
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    await waitFor(async () => {
      const chunk = await reader?.read();
      if (chunk?.value !== undefined) text += decoder.decode(chunk.value as Uint8Array);
      return text.includes(": ping");
    }, 3_000);
    controller.abort();
    expect(text).toContain(": ping");
  });
});
