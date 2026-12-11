/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unnecessary-type-assertion -- res.json() is untyped by design */
import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import { executeRun, type RunEngineDeps } from "@chatbot/application";
import {
  DEFAULT_RUN_LIMITS,
  asBotVersionId,
  asRunId,
  asTenantId,
  type RunId,
} from "@chatbot/domain";
import {
  FakeClock,
  FakeDigest,
  FakeSkillExecutor,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  InMemoryRunQueue,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  uuidFor,
} from "@chatbot/ports/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app";

const API_KEY = "test-api-key-0123456789";
const tenantId = asTenantId(uuidFor("mvp-tenant"));
const botVersionId = asBotVersionId(uuidFor("mvp-bot"));
const auth = { authorization: `Bearer ${API_KEY}` };

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

function setup() {
  const clock = new FakeClock();
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const queue = new InMemoryRunQueue();
  const configurations = new InMemoryRunConfigurationSource();
  configurations.set({
    botVersionId,
    systemPrompt: "s",
    model: "fake-model",
    tools: [
      {
        name: "pay__refund",
        description: "Refunds a payment.",
        inputSchema: { type: "object" },
        requiresApproval: true,
      },
    ],
  });
  const skills = new FakeSkillExecutor({
    pay__refund: () => ({ ok: true, data: { refunded: 5 } }),
  });
  const engine: RunEngineDeps = {
    persistence,
    llm: new FakeLlmProvider(scripts.requiresApproval("pay__refund", { amount: 5 }, "Refunded.")),
    skills,
    digest: new FakeDigest(),
    events,
    configurations,
    clock,
    ids,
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
    ids,
    logger: new RecordingLogger(),
    config: {
      apiKey: API_KEY,
      tenantId,
      botVersionId,
      corsOrigins: ["https://app.example.com"],
      sseHeartbeatMs: 10_000,
    },
  });
  open = app;
  const call = async (method: "GET" | "POST", url: string, body?: unknown, headers = auth) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers,
      ...(body === undefined ? {} : { payload: body as never }),
    });
    return { status: res.statusCode, json: res.json() as any };
  };
  const pausedRun = async (): Promise<RunId> => {
    const conv = (await call("POST", "/conversations")).json.data.id as string;
    const sent = await call("POST", `/conversations/${conv}/messages`, { text: "refund me" });
    const runId = asRunId(sent.json.data.run.id as string);
    await executeRun(engine, { tenantId, runId });
    return runId;
  };
  return { call, pausedRun, engine, skills };
}

describe("approvals", () => {
  it("lists the waiting call with its exact arguments, and decides it, resuming the run", async () => {
    const { call, pausedRun, engine, skills } = setup();
    const runId = await pausedRun();
    expect((await call("GET", `/runs/${runId}`)).json.data.status).toBe("requires_action");

    const listed = await call("GET", `/runs/${runId}/approvals`);
    expect(listed.status).toBe(200);
    const [pending] = listed.json.data as any[];
    expect(pending).toMatchObject({
      skill: "pay__refund",
      status: "pending",
      arguments: { amount: 5 },
    });
    expect(typeof pending.input_hash).toBe("string");

    const decided = await call("POST", `/runs/${runId}/approvals`, {
      call_id: pending.call_id,
      decision: "approve",
      input_hash: pending.input_hash,
    });
    expect(decided.status).toBe(200);
    expect(decided.json.data.approval).toMatchObject({ status: "approved", decided_by: "api" });
    expect(decided.json.data.run.status).toBe("in_progress");
    expect(skills.invocations).toBe(0);

    // A worker picks the resumed run up and finishes it.
    expect(await executeRun(engine, { tenantId, runId })).toEqual({ kind: "completed" });
    expect(skills.effects).toHaveLength(1);
    expect((await call("GET", `/runs/${runId}`)).json.data.status).toBe("completed");
  });

  it("rejects: the run goes on and the tool never runs", async () => {
    const { call, pausedRun, engine, skills } = setup();
    const runId = await pausedRun();
    const [pending] = (await call("GET", `/runs/${runId}/approvals`)).json.data as any[];
    const decided = await call("POST", `/runs/${runId}/approvals`, {
      call_id: pending.call_id,
      decision: "reject",
      input_hash: pending.input_hash,
    });
    expect(decided.json.data.approval.status).toBe("rejected");
    expect(await executeRun(engine, { tenantId, runId })).toEqual({ kind: "completed" });
    expect(skills.invocations).toBe(0);
  });

  it("answers 422 for a wrong hash and for a malformed decision, and 409 for a second one", async () => {
    const { call, pausedRun } = setup();
    const runId = await pausedRun();
    const [pending] = (await call("GET", `/runs/${runId}/approvals`)).json.data as any[];
    const base = { call_id: pending.call_id, decision: "approve", input_hash: pending.input_hash };

    const wrong = await call("POST", `/runs/${runId}/approvals`, { ...base, input_hash: "nope" });
    expect([wrong.status, wrong.json.error.code]).toEqual([422, "APPROVAL_INVALID"]);

    for (const [patch, field] of [
      [{ call_id: "" }, "call_id"],
      [{ call_id: 5 }, "call_id"],
      [{ decision: "maybe" }, "decision"],
      [{ input_hash: undefined }, "input_hash"],
    ] as const) {
      const r = await call("POST", `/runs/${runId}/approvals`, { ...base, ...patch });
      expect([field, r.status, r.json.error.code, r.json.error.details?.fields]).toEqual([
        field,
        422,
        "VALIDATION_FAILED",
        [field],
      ]);
    }

    expect((await call("POST", `/runs/${runId}/approvals`, base)).status).toBe(200);
    const again = await call("POST", `/runs/${runId}/approvals`, { ...base, decision: "reject" });
    expect([again.status, again.json.error.code]).toEqual([409, "APPROVAL_ALREADY_DECIDED"]);
  });

  it("answers 404 for an unknown run or call, and 401 without the key", async () => {
    const { call, pausedRun } = setup();
    const runId = await pausedRun();
    const unknownRun = await call("POST", `/runs/${uuidFor("none")}/approvals`, {
      call_id: "x",
      decision: "approve",
      input_hash: "h",
    });
    expect(unknownRun.status).toBe(404);
    expect((await call("GET", `/runs/${uuidFor("none")}/approvals`)).status).toBe(404);
    const unknownCall = await call("POST", `/runs/${runId}/approvals`, {
      call_id: "nope",
      decision: "approve",
      input_hash: "h",
    });
    expect(unknownCall.status).toBe(404);
    expect((await call("GET", `/runs/${runId}/approvals`, undefined, {} as never)).status).toBe(
      401,
    );
  });
});
