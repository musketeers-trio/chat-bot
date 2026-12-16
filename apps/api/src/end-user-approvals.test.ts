/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unnecessary-type-assertion -- res.json() is untyped by design */
import { FakeLlmProvider, scripts } from "@chatbot/adapters-llm/fake";
import {
  approveCompany,
  createKey,
  createSuperUser,
  executeRun,
  registerCompany,
  type ConsoleDeps,
  type RunEngineDeps,
} from "@chatbot/application";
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
  InMemoryConsoleStore,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunConfigurationSource,
  InMemoryRunQueue,
  RecordingLogger,
  RecordingMeter,
  RecordingTracer,
  fakePasswordHasher,
  uuidFor,
} from "@chatbot/ports/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app";

const API_KEY = "test-api-key-0123456789";
const botVersionId = asBotVersionId(uuidFor("mvp-bot"));

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function setup() {
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  const clock = new FakeClock();
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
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
  const consoleDeps: ConsoleDeps = {
    store: new InMemoryConsoleStore(),
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        const secret = `mk_live_${String((n += 1)).padStart(32, "0")}`;
        return { secret, prefix: "mk_live_", last4: secret.slice(-4), keyHash: `h:${secret}` };
      },
      hash: (secret) => `h:${secret}`,
    },
    endUserMinter: {
      mint: () => {
        const secret = `eu_${String((n += 1)).padStart(32, "0")}`;
        return { secret, tokenHash: `h:${secret}` };
      },
      hash: (secret) => `h:${secret}`,
    },
    clock,
    ids,
  };
  const engine: RunEngineDeps = {
    persistence,
    llm: new FakeLlmProvider(scripts.requiresApproval("pay__refund", { amount: 5 }, "Refunded.")),
    skills: new FakeSkillExecutor({ pay__refund: () => ({ ok: true, data: { refunded: 5 } }) }),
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
    queue: new InMemoryRunQueue(),
    events,
    clock,
    ids,
    logger: new RecordingLogger(),
    config: {
      apiKey: API_KEY,
      tenantId: asTenantId(uuidFor("mvp-tenant")),
      botVersionId,
      corsOrigins: [],
      sseHeartbeatMs: 10_000,
    },
    console: consoleDeps,
  });
  open = app;

  const call = async (
    bearer: string,
    method: "GET" | "POST",
    url: string,
    opts: { body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: { authorization: `Bearer ${bearer}`, ...opts.headers },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return { status: res.statusCode, json: res.json() as any };
  };

  const root = await createSuperUser(consoleDeps, {
    email: "root@musk.ai",
    password: "password-root",
  });
  if (!root.ok) throw new Error("setup failed");
  const reg = await registerCompany(consoleDeps, {
    company: "Acme",
    email: "ana@acme.co",
    password: "password-1",
  });
  if (!reg.ok || reg.value.company === undefined) throw new Error("setup failed");
  const companyId = reg.value.company.id;
  const rootActor = { userId: root.value.id, role: "super" as const };
  await approveCompany(consoleDeps, rootActor, companyId);
  const key = await createKey(consoleDeps, rootActor, { companyId, label: "Production" });
  if (!key.ok) throw new Error("setup failed");

  const mint = async (externalId: string) => {
    const r = await call(key.value.secret, "POST", "/end-user-tokens", {
      body: { end_user: { external_id: externalId } },
    });
    return r.json.data.token as string;
  };

  /** A person sends a message and the run stops waiting for approval of `pay__refund`. */
  const pausedRun = async (token: string): Promise<RunId> => {
    const conv = (await call(token, "POST", "/conversations")).json.data.id as string;
    const sent = await call(token, "POST", `/conversations/${conv}/messages`, {
      body: { text: "refund me" },
    });
    const runId = asRunId(sent.json.data.run.id as string);
    await executeRun(engine, { tenantId: asTenantId(companyId), runId });
    return runId;
  };

  const pending = async (bearer: string, runId: RunId): Promise<any> => {
    const listed = await call(bearer, "GET", `/runs/${runId}/approvals`);
    return (listed.json.data as unknown[])[0];
  };

  return { call, mint, pausedRun, pending, companySecret: key.value.secret, companyId };
}

describe("a person decides the actions of their own run", () => {
  it("approves what the chat waits for, is recorded as that person, and the run resumes", async () => {
    const { call, mint, pausedRun, pending } = await setup();
    const token = await mint("cust-1");
    const runId = await pausedRun(token);
    expect((await call(token, "GET", `/runs/${runId}`)).json.data.status).toBe("requires_action");
    const ask = await pending(token, runId);
    expect(ask).toMatchObject({
      skill: "pay__refund",
      status: "pending",
      arguments: { amount: 5 },
    });

    const decided = await call(token, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: ask.call_id, decision: "approve", input_hash: ask.input_hash },
    });
    expect(decided.status).toBe(200);
    expect(decided.json.data.approval).toMatchObject({
      status: "approved",
      decided_by: "end_user:cust-1",
    });
    expect(decided.json.meta).toEqual({ request_id: expect.any(String) });
    expect((await call(token, "GET", `/runs/${runId}`)).json.data.status).not.toBe(
      "requires_action",
    );
  });

  it("can reject instead", async () => {
    const { call, mint, pausedRun, pending } = await setup();
    const token = await mint("cust-1");
    const runId = await pausedRun(token);
    const ask = await pending(token, runId);
    const decided = await call(token, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: ask.call_id, decision: "reject", input_hash: ask.input_hash },
    });
    expect(decided.status).toBe(200);
    expect(decided.json.data.approval).toMatchObject({ status: "rejected" });
  });

  it("cannot decide for another person: that run is a 404 and stays waiting", async () => {
    const { call, mint, pausedRun, pending, companySecret } = await setup();
    const mine = await mint("cust-1");
    const other = await mint("cust-2");
    const runId = await pausedRun(mine);
    const ask = await pending(mine, runId);
    const r = await call(other, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: ask.call_id, decision: "approve", input_hash: ask.input_hash },
    });
    expect(r.status).toBe(404);
    expect((await pending(companySecret, runId)).status).toBe("pending");
  });

  it("still needs the exact call and input it was shown, like everyone else", async () => {
    const { call, mint, pausedRun, pending } = await setup();
    const token = await mint("cust-1");
    const runId = await pausedRun(token);
    const ask = await pending(token, runId);
    for (const body of [
      { call_id: ask.call_id, decision: "approve", input_hash: "tampered" },
      { call_id: "other", decision: "approve", input_hash: ask.input_hash },
      { call_id: ask.call_id, decision: "maybe", input_hash: ask.input_hash },
      {},
    ]) {
      const r = await call(token, "POST", `/runs/${runId}/approvals`, { body });
      expect(r.status).toBeGreaterThanOrEqual(400);
    }
    expect((await pending(token, runId)).status).toBe("pending");
  });

  it("is refused when it also claims to be a console user (x-user-id), like every other person route", async () => {
    const { call, mint, pausedRun, pending } = await setup();
    const token = await mint("cust-1");
    const runId = await pausedRun(token);
    const ask = await pending(token, runId);
    const r = await call(token, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: ask.call_id, decision: "approve", input_hash: ask.input_hash },
      headers: { "x-user-id": "00000000-0000-4000-8000-0000000000aa" },
    });
    expect(r.status).toBe(401);
  });

  it("keeps the company's own decision recorded as the company", async () => {
    const { call, mint, pausedRun, pending, companySecret, companyId } = await setup();
    const token = await mint("cust-1");
    const runId = await pausedRun(token);
    const ask = await pending(companySecret, runId);
    const decided = await call(companySecret, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: ask.call_id, decision: "approve", input_hash: ask.input_hash },
    });
    expect(decided.status).toBe(200);
    expect(decided.json.data.approval.decided_by).toBe(`company:${companyId}`);
  });
});
