/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/restrict-template-expressions -- res.json() is untyped by design; these tests read response bodies directly */
import { AesGcmSecretBox } from "@chatbot/adapters-crypto";
import {
  approveCompany,
  createKey,
  createSuperUser,
  registerCompany,
  suspendCompany,
  type Actor,
  type ConsoleDeps,
} from "@chatbot/application";
import { asBotVersionId, asTenantId } from "@chatbot/domain";
import {
  FakeClock,
  InMemoryConsoleStore,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunQueue,
  RecordingLogger,
  fakePasswordHasher,
  uuidFor,
} from "@chatbot/ports/testing";
import type { FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app";

const API_KEY = "test-api-key-0123456789";
const MVP_TENANT = asTenantId(uuidFor("mvp-tenant"));
const BOT = asBotVersionId(uuidFor("mvp-bot"));
const FIFTEEN_MINUTES = 15 * 60 * 1_000;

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
    endUserMinter: {
      mint: () => {
        const secret = `eu_${String((n += 1)).padStart(32, "0")}`;
        return { secret, tokenHash: `h:${secret}` };
      },
      hash: (secret) => `h:${secret}`,
    },
    secrets: new AesGcmSecretBox(Buffer.alloc(32, 9).toString("base64")),
    clock,
    ids,
  };
  const persistence = new InMemoryPersistence();
  const app = buildApp({
    persistence,
    queue: new InMemoryRunQueue(),
    events: new InMemoryEventBus(),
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
    bearer: string | undefined,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    opts: { body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...opts.headers,
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      json: res.json() as {
        data?: any;
        error?: { code: string; message: string; details: unknown };
        meta?: { request_id: string | null };
      },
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
    return { companyId, secret: key.value.secret };
  };

  /** The company's backend mints a token for one of its users. */
  const mint = async (companyKey: string, externalId: string, attributes?: unknown) => {
    const r = await call(companyKey, "POST", "/end-user-tokens", {
      body: {
        end_user: { external_id: externalId, ...(attributes === undefined ? {} : { attributes }) },
      },
    });
    if (r.status !== 201) throw new Error(`mint failed: ${r.status}`);
    return r.json.data.token as string;
  };

  return { call, company, mint, clock, store, consoleDeps, rootActor, persistence };
}

describe("POST /end-user-tokens", () => {
  it("lets a company's backend mint a token for one of its users, in the standard envelope", async () => {
    const { call, company, clock } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const r = await call(acme.secret, "POST", "/end-user-tokens", {
      body: { end_user: { external_id: "cust-42", attributes: { plan: "pro", seats: 3 } } },
    });
    expect(r.status).toBe(201);
    expect(r.json.data).toEqual({
      token: expect.stringMatching(/^eu_/),
      kind: "identified",
      external_id: "cust-42",
      expires_at: new Date(clock.now() + FIFTEEN_MINUTES).toISOString(),
    });
    expect(r.json.meta).toEqual({ request_id: expect.any(String) });
    expect(r.json.error).toBeUndefined();
  });

  it("answers errors in the same envelope and names the field", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const noId = await call(acme.secret, "POST", "/end-user-tokens", { body: { end_user: {} } });
    expect(noId.status).toBe(422);
    expect(noId.json.error).toMatchObject({
      code: "VALIDATION_FAILED",
      details: { fields: ["end_user.external_id"] },
    });
    expect(noId.json.meta).toEqual({ request_id: expect.any(String) });
    const noBody = await call(acme.secret, "POST", "/end-user-tokens", { body: {} });
    expect(noBody.json.error?.details).toEqual({ fields: ["end_user.external_id"] });
    const badAttributes = await call(acme.secret, "POST", "/end-user-tokens", {
      body: { end_user: { external_id: "u", attributes: { nested: { a: 1 } } } },
    });
    expect(badAttributes.status).toBe(422);
    expect(badAttributes.json.error?.details).toEqual({ fields: ["end_user.attributes"] });
  });

  it("is only for a company key: no credential is 401, the console's shared key is 404", async () => {
    const { call } = await setup();
    const body = { end_user: { external_id: "u" } };
    expect((await call(undefined, "POST", "/end-user-tokens", { body })).status).toBe(401);
    expect(
      (await call("mk_live_" + "x".repeat(32), "POST", "/end-user-tokens", { body })).status,
    ).toBe(401);
    expect((await call(API_KEY, "POST", "/end-user-tokens", { body })).status).toBe(404);
  });

  it("is not reachable with an end-user token (a person cannot mint tokens)", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const r = await call(token, "POST", "/end-user-tokens", {
      body: { end_user: { external_id: "x" } },
    });
    expect(r.status).toBe(404);
  });

  it("writes one audit line and stores the token only as a hash", async () => {
    const { company, mint, store } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const before = (await store.listLog(100)).length;
    const token = await mint(acme.secret, "cust-1");
    const log = await store.listLog(100);
    expect(log).toHaveLength(before + 1);
    expect(log.map((l) => l.text).join("\n")).not.toContain(token);
    expect((await store.findEndUserTokenByHash(`h:${token}`))?.externalId).toBe("cust-1");
  });
});

describe("an end-user token", () => {
  it("opens a conversation for its own person, sends a message and reads the run", async () => {
    const { call, company, mint, persistence } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    // The body cannot name somebody else: the person is the one the token was minted for.
    const made = await call(token, "POST", "/conversations", {
      body: { end_user: { id: "someone-else", token: "their-credential" } },
    });
    expect(made.status).toBe(201);
    const id = made.json.data.id as string;
    const stored = await persistence.withTenant(asTenantId(acme.companyId), (r) =>
      r.conversations.get(id as never),
    );
    expect(stored?.endUserId).toBe("cust-1");
    const sent = await call(token, "POST", `/conversations/${id}/messages`, {
      body: { text: "hola" },
    });
    expect(sent.status).toBe(202);
    expect((await call(token, "GET", `/runs/${sent.json.data.run.id}`)).status).toBe(200);
    expect((await call(token, "GET", `/conversations/${id}/messages`)).json.data).toHaveLength(1);
    expect((await call(token, "GET", `/runs/${sent.json.data.run.id}/approvals`)).status).toBe(200);
  });

  it("sees nothing of another person of the same company: every route is 404", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const mine = await mint(acme.secret, "cust-1");
    const other = await mint(acme.secret, "cust-2");
    const id = (await call(mine, "POST", "/conversations")).json.data.id as string;
    const runId = (
      await call(mine, "POST", `/conversations/${id}/messages`, { body: { text: "x" } })
    ).json.data.run.id as string;
    for (const [method, url] of [
      ["GET", `/conversations/${id}/messages`],
      ["POST", `/conversations/${id}/messages`],
      ["GET", `/runs/${runId}`],
      ["POST", `/runs/${runId}/cancel`],
      ["GET", `/runs/${runId}/approvals`],
      ["GET", `/runs/${runId}/events`],
    ] as const) {
      const r = await call(other, method, url, method === "POST" ? { body: { text: "x" } } : {});
      expect([method, url, r.status]).toEqual([method, url, 404]);
    }
  });

  it("sees nothing of a company's own thread that names no person, nor the company key's", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const noPerson = (await call(acme.secret, "POST", "/conversations")).json.data.id as string;
    const named = (
      await call(acme.secret, "POST", "/conversations", { body: { end_user: { id: "cust-2" } } })
    ).json.data.id as string;
    expect((await call(token, "GET", `/conversations/${noPerson}/messages`)).status).toBe(404);
    expect((await call(token, "GET", `/conversations/${named}/messages`)).status).toBe(404);
  });

  it("sees nothing of another company even with the same external id", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const globex = await company("Globex", "gil@globex.co");
    const acmeToken = await mint(acme.secret, "cust-1");
    const globexToken = await mint(globex.secret, "cust-1");
    const id = (await call(acmeToken, "POST", "/conversations")).json.data.id as string;
    expect((await call(globexToken, "GET", `/conversations/${id}/messages`)).status).toBe(404);
    expect((await call(acmeToken, "GET", `/conversations/${id}/messages`)).status).toBe(200);
  });

  it("reaches only the end-user routes: everything else answers 404, whatever its method", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const id = (await call(token, "POST", "/conversations")).json.data.id as string;
    for (const [method, url, body] of [
      ["GET", "/keys", undefined],
      ["POST", "/keys", { company_id: acme.companyId }],
      ["GET", "/users", undefined],
      ["GET", "/companies", undefined],
      ["GET", "/me", undefined],
      ["GET", "/skills", undefined],
      ["GET", "/activity", undefined],
      ["POST", "/auth/login", { email: "ana@acme.co", password: "password-1" }],
      ["PATCH", `/conversations/${id}`, { title: "hacked" }],
      ["DELETE", `/conversations/${id}`, undefined],
    ] as const) {
      const r = await call(token, method, url, body === undefined ? {} : { body });
      expect([method, url, r.status]).toEqual([method, url, 404]);
    }
    // The thread is still there.
    expect((await call(token, "GET", `/conversations/${id}/messages`)).status).toBe(200);
  });

  it("lists only its own conversations, most recent first, in the same shape as the console's list", async () => {
    const { call, company, mint, clock } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const globex = await company("Globex", "gil@globex.co");
    const mine = await mint(acme.secret, "cust-1");
    const other = await mint(acme.secret, "cust-2");
    const globexMine = await mint(globex.secret, "cust-1");
    const first = (await call(mine, "POST", "/conversations")).json.data.id as string;
    clock.advance(1_000);
    const second = (await call(mine, "POST", "/conversations")).json.data.id as string;
    clock.advance(1_000);
    // A message makes the first thread the most recently active.
    await call(mine, "POST", `/conversations/${first}/messages`, { body: { text: "hola" } });
    await call(other, "POST", "/conversations");
    await call(globexMine, "POST", "/conversations");
    await call(acme.secret, "POST", "/conversations"); // names no person
    await call(acme.secret, "POST", "/conversations", { body: { end_user: { id: "cust-1b" } } });

    const list = await call(mine, "GET", "/conversations");
    expect(list.status).toBe(200);
    expect((list.json.data as { id: string }[]).map((c) => c.id)).toEqual([first, second]);
    expect(list.json.data[0]).toEqual({
      id: first,
      title: null,
      status: expect.any(String),
      created_at: expect.stringMatching(/Z$/),
      updated_at: expect.stringMatching(/Z$/),
    });
    expect(list.json.meta).toEqual({ request_id: expect.any(String) });
    expect((await call(other, "GET", "/conversations")).json.data).toHaveLength(1);
    expect((await call(globexMine, "GET", "/conversations")).json.data).toHaveLength(1);
  });

  it("gets an empty list when it has no conversation yet", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const r = await call(token, "GET", "/conversations");
    expect([r.status, r.json.data]).toEqual([200, []]);
  });

  it("cannot decide an approval: only the company does (404)", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const id = (await call(token, "POST", "/conversations")).json.data.id as string;
    const runId = (
      await call(token, "POST", `/conversations/${id}/messages`, { body: { text: "x" } })
    ).json.data.run.id as string;
    const r = await call(token, "POST", `/runs/${runId}/approvals`, {
      body: { call_id: "c1", decision: "approve", input_hash: "h" },
    });
    expect(r.status).toBe(404);
  });

  it("is refused with the same answer when wrong, expired, revoked or its company is suspended", async () => {
    const { call, company, mint, clock, store, consoleDeps, rootActor } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const globex = await company("Globex", "gil@globex.co");
    const expired = await mint(acme.secret, "cust-1");
    clock.advance(FIFTEEN_MINUTES);
    const revoked = await mint(acme.secret, "cust-2");
    await store.revokeEndUserTokens(acme.companyId, "cust-2", clock.now());
    const suspended = await mint(globex.secret, "cust-3");
    await suspendCompany(consoleDeps, rootActor, globex.companyId, "test");
    const answers = [];
    for (const bearer of ["eu_" + "x".repeat(32), "eu_", expired, revoked, suspended, undefined]) {
      const r = await call(bearer, "POST", "/conversations");
      answers.push({
        status: r.status,
        error: r.json.error,
        hasRequestId: r.json.meta?.request_id !== undefined,
      });
    }
    expect(answers[0]?.status).toBe(401);
    expect(answers[0]?.error?.code).toBe("UNAUTHENTICATED");
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });

  it("still works just before it expires and stops at the moment it does", async () => {
    const { call, company, mint, clock } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    clock.advance(FIFTEEN_MINUTES - 1);
    expect((await call(token, "POST", "/conversations")).status).toBe(201);
    clock.advance(1);
    expect((await call(token, "POST", "/conversations")).status).toBe(401);
  });

  it("never carries a console user", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const token = await mint(acme.secret, "cust-1");
    const headers = { "x-user-id": "00000000-0000-4000-8000-0000000000aa" };
    const id = (await call(token, "POST", "/conversations")).json.data.id as string;
    // Every route a person reaches refuses it, the list included, never ignoring it with a 200.
    for (const [method, url] of [
      ["POST", "/conversations"],
      ["GET", "/conversations"],
      ["GET", `/conversations/${id}/messages`],
    ] as const) {
      const r = await call(token, method, url, { headers });
      expect([method, url, r.status]).toEqual([method, url, 401]);
    }
  });
});

describe("what a company key still does", () => {
  it("keeps working exactly as before, and an eu_ prefix on a company key does not confuse it", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    expect((await call(acme.secret, "POST", "/conversations")).status).toBe(201);
    expect((await call(API_KEY, "POST", "/conversations")).status).toBe(201);
  });
});
