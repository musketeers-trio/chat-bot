/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment -- res.json() is untyped by design; these tests read response bodies directly */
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
const PLATFORM_ORIGIN = "https://console.musk.test";
const ACME_SITE = "https://app.acme.co";
const OTHER_SITE = "https://portal.other.co";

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
    clock,
    ids,
  };
  const app = buildApp({
    persistence: new InMemoryPersistence(),
    queue: new InMemoryRunQueue(),
    events: new InMemoryEventBus(),
    clock,
    ids,
    logger: new RecordingLogger(),
    config: {
      apiKey: API_KEY,
      tenantId: MVP_TENANT,
      botVersionId: BOT,
      corsOrigins: [PLATFORM_ORIGIN],
      sseHeartbeatMs: 10_000,
    },
    console: consoleDeps,
  });
  open = app;

  const call = async (
    bearer: string | undefined,
    method: "GET" | "POST" | "PUT" | "OPTIONS",
    url: string,
    opts: { body?: unknown; headers?: Record<string, string>; user?: string } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...(opts.user === undefined ? {} : { "x-user-id": opts.user }),
        ...opts.headers,
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      headers: res.headers,
      json: (res.body === "" ? {} : res.json()) as {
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

  /** An approved company with an admin user and one API key. */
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
    return { companyId, userId: reg.value.user.id, secret: key.value.secret };
  };

  const configure = (userId: string, origins: string[]) =>
    call(undefined, "PUT", "/company/embed", {
      user: userId,
      headers: { authorization: `Bearer ${API_KEY}` },
      body: { theme: "dark", greeting: "Hola", allowed_origins: origins },
    });

  const mint = async (companyKey: string, externalId: string) => {
    const r = await call(companyKey, "POST", "/end-user-tokens", {
      body: { end_user: { external_id: externalId } },
    });
    if (r.status !== 201) throw new Error(`mint failed: ${String(r.status)}`);
    return r.json.data.token as string;
  };

  return { call, company, configure, mint, store, clock, consoleDeps, rootActor };
}

describe("GET and PUT /company/embed", () => {
  it("starts with nothing allowed, then saves and reads back the company's configuration", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const first = await call(API_KEY, "GET", "/company/embed", { user: acme.userId });
    expect(first.status).toBe(200);
    expect(first.json.data).toEqual({
      theme: "auto",
      greeting: "",
      allowed_origins: [],
      updated_at: null,
    });
    expect(first.json.meta).toEqual({ request_id: expect.any(String) });

    const saved = await configure(acme.userId, [ACME_SITE, "https://App.acme.co/"]);
    expect(saved.status).toBe(200);
    expect(saved.json.data).toEqual({
      theme: "dark",
      greeting: "Hola",
      allowed_origins: [ACME_SITE],
      updated_at: expect.stringMatching(/Z$|[+-]\d\d:\d\d$/),
    });
    expect((await call(API_KEY, "GET", "/company/embed", { user: acme.userId })).json.data).toEqual(
      saved.json.data,
    );
  });

  it("names the field when the body is not valid, in the error envelope", async () => {
    const { call, company } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const bad = (body: unknown) =>
      call(API_KEY, "PUT", "/company/embed", { user: acme.userId, body });
    const wildcard = await bad({
      theme: "dark",
      greeting: "",
      allowed_origins: ["https://*.acme.co"],
    });
    expect(wildcard.status).toBe(422);
    expect(wildcard.json.error).toMatchObject({
      code: "VALIDATION_FAILED",
      details: { fields: ["allowed_origins"] },
    });
    expect(wildcard.json.meta).toEqual({ request_id: expect.any(String) });
    expect(
      (await bad({ theme: "neon", greeting: "", allowed_origins: [] })).json.error?.details,
    ).toEqual({
      fields: ["theme"],
    });
    expect((await bad({})).status).toBe(422);
  });

  it("is for a signed-in company user only: no user is 401; platform staff, a company key and a person get 404", async () => {
    const { call, company, rootActor, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    expect((await call(API_KEY, "GET", "/company/embed")).status).toBe(401);
    expect((await call(API_KEY, "GET", "/company/embed", { user: rootActor.userId })).status).toBe(
      404,
    );
    expect((await call(acme.secret, "GET", "/company/embed")).status).toBe(404);
    expect(
      (
        await call(acme.secret, "PUT", "/company/embed", {
          body: { theme: "dark", greeting: "", allowed_origins: [] },
        })
      ).status,
    ).toBe(404);
    const token = await mint(acme.secret, "cust-1");
    expect((await call(token, "GET", "/company/embed")).status).toBe(404);
    expect(
      (
        await call(token, "PUT", "/company/embed", {
          body: { theme: "dark", greeting: "", allowed_origins: [ACME_SITE] },
        })
      ).status,
    ).toBe(404);
  });

  it("keeps each company's configuration apart", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const other = await company("Other", "o@other.co");
    await configure(acme.userId, [ACME_SITE]);
    expect(
      (await call(API_KEY, "GET", "/company/embed", { user: other.userId })).json.data
        .allowed_origins,
    ).toEqual([]);
  });
});

describe("GET /embed/companies/:id (what the iframe page reads)", () => {
  it("gives the page the public fields of an approved company, with the console's shared key", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    const r = await call(API_KEY, "GET", `/embed/companies/${acme.companyId}`);
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({
      company_id: acme.companyId,
      theme: "dark",
      greeting: "Hola",
      allowed_origins: [ACME_SITE],
      appearance: {},
    });
  });

  it("carries the look the company saved in its profile, and nothing private", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    const saved = await call(undefined, "PUT", "/me/settings", {
      user: acme.userId,
      headers: { authorization: `Bearer ${API_KEY}` },
      body: {
        settings: {
          name: "Musk",
          userName: "Ana Gómez",
          accent: "#e11d48",
          costume: "dino",
          tone: "calmado",
          voiceId: "voice-1",
        },
      },
    });
    expect(saved.status).toBe(200);
    const r = await call(API_KEY, "GET", `/embed/companies/${acme.companyId}`);
    expect(r.json.data.appearance).toEqual({
      name: "Musk",
      accent: "#e11d48",
      costume: "dino",
      tone: "calmado",
    });
    expect(JSON.stringify(r.json)).not.toMatch(/Ana|voice/);
  });

  it("is for the shared key only: a company key and a person's token get 404, no key 401", async () => {
    const { call, company, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const url = `/embed/companies/${acme.companyId}`;
    expect((await call(undefined, "GET", url)).status).toBe(401);
    expect((await call(acme.secret, "GET", url)).status).toBe(404);
    expect((await call(await mint(acme.secret, "cust-1"), "GET", url)).status).toBe(404);
  });

  it("answers 404 for an unknown, malformed or suspended company", async () => {
    const { call, company, consoleDeps, rootActor } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await suspendCompany(consoleDeps, rootActor, acme.companyId, "test");
    for (const id of [acme.companyId, uuidFor("nobody"), "nope"]) {
      expect((await call(API_KEY, "GET", `/embed/companies/${id}`)).status).toBe(404);
    }
  });
});

describe("CORS for a person's browser", () => {
  const withOrigin = (origin: string) => ({ headers: { origin } });

  it("answers the preflight only for an origin an approved company lists", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    const ok = await call(undefined, "OPTIONS", "/conversations", withOrigin(ACME_SITE));
    expect(ok.status).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe(ACME_SITE);
    expect(ok.headers["access-control-allow-headers"]).toContain("Authorization");
    expect(ok.headers.vary).toContain("Origin");
    const no = await call(
      undefined,
      "OPTIONS",
      "/conversations",
      withOrigin("https://evil.example"),
    );
    expect(no.headers["access-control-allow-origin"]).toBeUndefined();
    const lookalike = await call(
      undefined,
      "OPTIONS",
      "/conversations",
      withOrigin("https://APP.acme.co"),
    );
    expect(lookalike.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("lets a person's token read its answers only from the origins of ITS company", async () => {
    const { call, company, configure, mint } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    const other = await company("Other", "o@other.co");
    await configure(acme.userId, [ACME_SITE]);
    await configure(other.userId, [OTHER_SITE]);
    const token = await mint(acme.secret, "cust-1");

    const fromAcme = await call(token, "GET", "/conversations", withOrigin(ACME_SITE));
    expect(fromAcme.status).toBe(200);
    expect(fromAcme.headers["access-control-allow-origin"]).toBe(ACME_SITE);
    // An origin of ANOTHER company is not an origin of this person's company.
    const fromOther = await call(token, "GET", "/conversations", withOrigin(OTHER_SITE));
    expect(fromOther.headers["access-control-allow-origin"]).toBeUndefined();
    const fromNowhere = await call(
      token,
      "GET",
      "/conversations",
      withOrigin("https://evil.example"),
    );
    expect(fromNowhere.headers["access-control-allow-origin"]).toBeUndefined();
    // Server to server: no Origin, no CORS headers.
    expect(
      (await call(token, "GET", "/conversations")).headers["access-control-allow-origin"],
    ).toBeUndefined();
  });

  it("lets the page read a 401 (an expired token) from a listed origin, and from no other", async () => {
    const { call, company, configure, mint, clock } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    const token = await mint(acme.secret, "cust-1");
    clock.advance(15 * 60 * 1_000);
    const listed = await call(token, "GET", "/conversations", withOrigin(ACME_SITE));
    expect(listed.status).toBe(401);
    expect(listed.headers["access-control-allow-origin"]).toBe(ACME_SITE);
    const unlisted = await call(token, "GET", "/conversations", withOrigin("https://evil.example"));
    expect(unlisted.status).toBe(401);
    expect(unlisted.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("stops listing a company's origins as soon as it is suspended", async () => {
    const { call, company, configure, consoleDeps, rootActor } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    await suspendCompany(consoleDeps, rootActor, acme.companyId, "test");
    const r = await call(undefined, "OPTIONS", "/conversations", withOrigin(ACME_SITE));
    expect(r.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("keeps the platform's own consoles working exactly as before", async () => {
    const { call } = await setup();
    const pre = await call(undefined, "OPTIONS", "/conversations", withOrigin(PLATFORM_ORIGIN));
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe(PLATFORM_ORIGIN);
    const res = await call(API_KEY, "GET", "/health", withOrigin(PLATFORM_ORIGIN));
    expect(res.headers["access-control-allow-origin"]).toBe(PLATFORM_ORIGIN);
  });

  it("never gives a company key or the shared key CORS for a company's origin", async () => {
    const { call, company, configure } = await setup();
    const acme = await company("Acme", "ana@acme.co");
    await configure(acme.userId, [ACME_SITE]);
    expect(
      (await call(acme.secret, "GET", "/conversations", withOrigin(ACME_SITE))).headers[
        "access-control-allow-origin"
      ],
    ).toBeUndefined();
    expect(
      (await call(API_KEY, "GET", "/conversations", withOrigin(ACME_SITE))).headers[
        "access-control-allow-origin"
      ],
    ).toBeUndefined();
  });
});
