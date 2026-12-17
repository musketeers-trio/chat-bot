/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/restrict-template-expressions -- res.json() is untyped by design; these tests read response bodies directly */
import { AesGcmSecretBox } from "@chatbot/adapters-crypto";
import { FakeLlmProvider, createByokResolver, scripts } from "@chatbot/adapters-llm";
import { createCompanyOfRun } from "@chatbot/adapters-persistence";
import {
  approveCompany,
  createApp,
  createKey,
  createSuperUser,
  executeRun,
  registerCompany,
  revokeKey,
  suspendCompany,
  type Actor,
  type ConsoleDeps,
  type RunEngineDeps,
} from "@chatbot/application";
import { DEFAULT_RUN_LIMITS, asBotVersionId, asRunId, asTenantId } from "@chatbot/domain";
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
const MVP_TENANT = asTenantId(uuidFor("mvp-tenant"));
const BOT = asBotVersionId(uuidFor("mvp-bot"));

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function setup() {
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  const clock = new FakeClock();
  const store = new InMemoryConsoleStore();
  const secrets = new AesGcmSecretBox(Buffer.alloc(32, 9).toString("base64"));
  const consoleDeps: ConsoleDeps = {
    store,
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        const secret = `mk_live_${String((n += 1)).padStart(32, "0")}`;
        return { secret, prefix: "mk_live_", last4: secret.slice(-4), keyHash: `h:${secret}` };
      },
      hash: (secret) => `h:${secret}`,
    },
    secrets,
    clock,
    ids,
  };
  const persistence = new InMemoryPersistence();
  const events = new InMemoryEventBus();
  const configurations = new InMemoryRunConfigurationSource();
  configurations.set({ botVersionId: BOT, systemPrompt: "s", model: "fake-model", tools: [] });
  const platformLlm = new FakeLlmProvider(scripts.plainAnswer("Hello from the platform"));
  const engine: RunEngineDeps = {
    persistence,
    llm: platformLlm,
    resolveLlm: createByokResolver({
      store,
      secrets,
      platform: platformLlm,
      companyOf: createCompanyOfRun({ persistence, store }),
    }),
    skills: new FakeSkillExecutor({}),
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
      tenantId: MVP_TENANT,
      botVersionId: BOT,
      corsOrigins: [],
      sseHeartbeatMs: 10_000,
    },
    console: consoleDeps,
  });
  open = app;

  const call = async (
    bearer: string,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    opts: { body?: unknown; user?: string } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        authorization: `Bearer ${bearer}`,
        ...(opts.user === undefined ? {} : { "x-user-id": opts.user }),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      json: res.json() as { data?: any; error?: { code: string; message: string } },
    };
  };

  const root = await createSuperUser(consoleDeps, {
    email: "root@musk.ai",
    password: "password-root",
  });
  if (!root.ok) throw new Error("setup failed");
  const rootActor: Actor = { userId: root.value.id, role: "super" };

  /** An approved company with one API key. */
  const company = async (name: string, email: string) => {
    const reg = await registerCompany(consoleDeps, {
      company: name,
      email,
      password: "password-1",
    });
    if (!reg.ok || reg.value.company === undefined) throw new Error("setup failed");
    const companyId = reg.value.company.id;
    await approveCompany(consoleDeps, rootActor, companyId);
    const key = await createKey(consoleDeps, rootActor, { companyId, label: "Production" });
    if (!key.ok) throw new Error("setup failed");
    return {
      companyId,
      userId: reg.value.user.id,
      secret: key.value.secret,
      keyId: key.value.key.id,
    };
  };
  const execute = (tenant: string, runId: string) =>
    executeRun(engine, { tenantId: asTenantId(tenant), runId: asRunId(runId) });
  return { call, company, store, consoleDeps, rootActor, execute, persistence };
}

describe("a company's API key", () => {
  it("opens a conversation, sends a message and reads the run, all inside the company", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const made = await call(acme.secret, "POST", "/conversations");
    expect(made.status).toBe(201);
    const id = made.json.data.id as string;
    const sent = await call(acme.secret, "POST", `/conversations/${id}/messages`, {
      body: { text: "hola" },
    });
    expect(sent.status).toBe(202);
    expect((await call(acme.secret, "GET", `/runs/${sent.json.data.run.id}`)).status).toBe(200);
    expect(
      (await call(acme.secret, "GET", `/conversations/${id}/messages`)).json.data,
    ).toHaveLength(1);
  });

  it("is refused when unknown, malformed, revoked or when its company is suspended", async () => {
    const { call, company, consoleDeps, rootActor } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    for (const bad of ["mk_live_" + "x".repeat(32), "mk_live_", "not-a-key", ""]) {
      expect([bad, (await call(bad, "POST", "/conversations")).status]).toEqual([bad, 401]);
    }
    expect((await call(acme.secret, "POST", "/conversations")).status).toBe(201);

    await suspendCompany(consoleDeps, rootActor, acme.companyId, "Over limit");
    expect((await call(acme.secret, "POST", "/conversations")).status).toBe(401);

    const other = await company("Nubex", "leo@nubex.io");
    expect((await call(other.secret, "POST", "/conversations")).status).toBe(201);
    await revokeKey(consoleDeps, rootActor, other.keyId);
    const revoked = await call(other.secret, "POST", "/conversations");
    expect([revoked.status, revoked.json.error?.code]).toEqual([401, "UNAUTHENTICATED"]);
  });

  it("never reaches another company's data, nor the console's, nor the other way around", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const nubex = await company("Nubex", "leo@nubex.io");
    const id = (await call(acme.secret, "POST", "/conversations")).json.data.id as string;
    const sent = await call(acme.secret, "POST", `/conversations/${id}/messages`, {
      body: { text: "secret" },
    });
    const runId = sent.json.data.run.id as string;

    for (const intruder of [nubex.secret, API_KEY]) {
      for (const [method, url] of [
        ["GET", `/conversations/${id}/messages`],
        ["POST", `/conversations/${id}/messages`],
        ["DELETE", `/conversations/${id}`],
        ["GET", `/runs/${runId}`],
        ["POST", `/runs/${runId}/cancel`],
        ["GET", `/runs/${runId}/events`],
      ] as const) {
        const r = await call(
          intruder,
          method,
          url,
          method === "POST" && url.endsWith("messages") ? { body: { text: "x" } } : {},
        );
        expect([intruder === API_KEY ? "console" : "other company", method, url, r.status]).toEqual(
          [intruder === API_KEY ? "console" : "other company", method, url, 404],
        );
      }
    }
    // The console's own thread is invisible to a company key as well.
    const mine = (await call(API_KEY, "POST", "/conversations")).json.data.id as string;
    expect((await call(acme.secret, "GET", `/conversations/${mine}/messages`)).status).toBe(404);
  });

  it("does not open the console's routes, and never carries a console user", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    for (const [method, url, body] of [
      ["POST", "/auth/login", { email: "ana@acme.co", password: "password-1" }],
      ["POST", "/auth/register", { company: "X Co", email: "x@x.co", password: "password-1" }],
      ["GET", "/users", undefined],
      ["GET", "/companies", undefined],
      ["GET", "/me", undefined],
      ["GET", "/keys", undefined],
      ["GET", "/conversations", undefined],
    ] as const) {
      const r = await call(acme.secret, method, url, body === undefined ? {} : { body });
      expect([method, url, r.status]).toEqual([method, url, 404]);
    }
    const spoof = await call(acme.secret, "POST", "/conversations", { user: acme.userId });
    expect(spoof.status).toBe(401);
  });

  it("leaves the console's shared key working exactly as before", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const mine = await call(API_KEY, "POST", "/conversations", { user: acme.userId });
    expect(mine.status).toBe(201);
    expect(
      (await call(API_KEY, "GET", "/conversations", { user: acme.userId })).json.data,
    ).toHaveLength(1);
  });
});

describe("which AI provider answers", () => {
  it("a call with a company key and no connected provider fails with a clear tenant error, never the platform's", async () => {
    const { call, company, execute } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const id = (await call(acme.secret, "POST", "/conversations")).json.data.id as string;
    const sent = await call(acme.secret, "POST", `/conversations/${id}/messages`, {
      body: { text: "hola" },
    });
    const runId = sent.json.data.run.id as string;

    expect(await execute(acme.companyId, runId)).toEqual({ kind: "failed" });
    const run = await call(acme.secret, "GET", `/runs/${runId}`);
    expect(run.json.data.status).toBe("failed");
    expect(run.json.data.error.code).toBe("LLM_NOT_CONFIGURED");
    expect(run.json.data.error.message).toContain("Connect your AI provider");
    // No assistant message was produced.
    expect(
      (
        (await call(acme.secret, "GET", `/conversations/${id}/messages`)).json.data as {
          role: string;
        }[]
      ).map((m) => m.role),
    ).toEqual(["user"]);
  });

  it("chat in the company's own console still works with the platform provider while it has none", async () => {
    const { call, company, execute } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const id = (await call(API_KEY, "POST", "/conversations", { user: acme.userId })).json.data
      .id as string;
    const sent = await call(API_KEY, "POST", `/conversations/${id}/messages`, {
      user: acme.userId,
      body: { text: "hola" },
    });
    expect(await execute(MVP_TENANT, sent.json.data.run.id as string)).toEqual({
      kind: "completed",
    });
    const messages = (
      await call(API_KEY, "GET", `/conversations/${id}/messages`, { user: acme.userId })
    ).json.data as { role: string }[];
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });
});

describe("keys of an app", () => {
  async function twoApps() {
    const w = await setup();
    const acme = await w.company("Acme", "ana@acme.co");
    const ana: Actor = { userId: acme.userId, role: "company", companyId: acme.companyId };
    const keyIn = async (name: string) => {
      const app = await createApp(w.consoleDeps, ana, { name });
      if (!app.ok) throw new Error("setup failed");
      const key = await createKey(w.consoleDeps, ana, {
        companyId: acme.companyId,
        label: name,
        appId: app.value.id,
      });
      if (!key.ok) throw new Error("setup failed");
      return { appId: app.value.id, secret: key.value.secret };
    };
    return { ...w, acme, tienda: await keyIn("Tienda"), soporte: await keyIn("Soporte") };
  }
  const conversationOf = async (
    w: Awaited<ReturnType<typeof twoApps>>,
    tenant: string,
    id: string,
  ) => w.persistence.withTenant(asTenantId(tenant), (r) => r.conversations.get(id as never));

  it("opens the thread for the key's app; a key without an app opens one for the whole company", async () => {
    const w = await twoApps();
    const made = await w.call(w.tienda.secret, "POST", "/conversations");
    expect(made.status).toBe(201);
    expect((await conversationOf(w, w.acme.companyId, made.json.data.id as string))?.appId).toBe(
      w.tienda.appId,
    );
    // The body cannot name another app for a key.
    const named = await w.call(w.tienda.secret, "POST", "/conversations", {
      body: { app_id: w.soporte.appId },
    });
    expect((await conversationOf(w, w.acme.companyId, named.json.data.id as string))?.appId).toBe(
      w.tienda.appId,
    );
    const loose = await w.call(w.acme.secret, "POST", "/conversations");
    expect(
      await conversationOf(w, w.acme.companyId, loose.json.data.id as string),
    ).not.toHaveProperty("appId");
  });

  it("keeps each app's threads from the keys of the other apps of the same company", async () => {
    const w = await twoApps();
    const id = (await w.call(w.tienda.secret, "POST", "/conversations")).json.data.id as string;
    const send = (secret: string) =>
      w.call(secret, "POST", `/conversations/${id}/messages`, { body: { text: "hola" } });
    expect((await send(w.soporte.secret)).status).toBe(404);
    expect((await send(w.acme.secret)).status).toBe(404);
    expect((await w.call(w.soporte.secret, "GET", `/conversations/${id}/messages`)).status).toBe(
      404,
    );
    expect((await send(w.tienda.secret)).status).toBe(202);
  });

  it("answers 404, not 500, to an app_id that is not an app id", async () => {
    const w = await twoApps();
    for (const appId of ["abc", 7, {}, ""]) {
      const r = await w.call(API_KEY, "POST", "/conversations", {
        user: w.acme.userId,
        body: { app_id: appId },
      });
      expect([appId, r.status]).toEqual([appId, 404]);
    }
  });

  it("lets a console user open a thread for one of the company's apps, never another company's", async () => {
    const w = await twoApps();
    const made = await w.call(API_KEY, "POST", "/conversations", {
      user: w.acme.userId,
      body: { app_id: w.tienda.appId },
    });
    expect(made.status).toBe(201);
    expect((await conversationOf(w, MVP_TENANT, made.json.data.id as string))?.appId).toBe(
      w.tienda.appId,
    );
    const nubex = await w.company("Nubex", "leo@nubex.io");
    const leo: Actor = { userId: nubex.userId, role: "company", companyId: nubex.companyId };
    const foreign = await createApp(w.consoleDeps, leo, { name: "Ajena" });
    if (!foreign.ok) throw new Error("setup failed");
    const refused = await w.call(API_KEY, "POST", "/conversations", {
      user: w.acme.userId,
      body: { app_id: foreign.value.id },
    });
    expect(refused.status).toBe(404);
  });
});
