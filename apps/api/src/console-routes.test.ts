/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/restrict-template-expressions -- res.json() is untyped by design; these tests read response bodies directly */
import { AesGcmSecretBox } from "@chatbot/adapters-crypto";
import { createSuperUser, type ConsoleDeps } from "@chatbot/application";
import { asBotVersionId, asTenantId } from "@chatbot/domain";
import {
  FakeClock,
  InMemoryConsoleStore,
  InMemorySkillRegistry,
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
const auth = { authorization: `Bearer ${API_KEY}` };
const ORIGIN = "https://app.example.com";

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function setup() {
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  const store = new InMemoryConsoleStore();
  const consoleDeps: ConsoleDeps = {
    store,
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        const secret = `mk_live_${String((n += 1)).padStart(32, "0")}`;
        return {
          secret,
          prefix: "mk_live_",
          last4: secret.slice(-4),
          keyHash: `h:${Array.from(secret).reverse().join("")}`,
        };
      },
      hash: (secret) => `h:${Array.from(secret).reverse().join("")}`,
    },
    secrets: new AesGcmSecretBox(Buffer.alloc(32, 7).toString("base64")),
    skills: {
      registry: new InMemorySkillRegistry(),
      secretGenerator: { generate: () => `whsec_${String((n += 1)).padStart(8, "0")}` },
      invoker: {
        invoke: () =>
          Promise.resolve({
            outcome: { ok: true as const, data: { id: 7 } },
            status: 201,
            durationMs: 5,
            excerpt: '{"id":7}',
          }),
      },
    },
    clock: new FakeClock(),
    ids,
  };
  const root = await createSuperUser(consoleDeps, {
    email: "root@musk.ai",
    password: "password-root",
  });
  if (!root.ok) throw new Error("setup failed");
  const persistence = new InMemoryPersistence();
  const app = buildApp({
    persistence,
    queue: new InMemoryRunQueue(),
    events: new InMemoryEventBus(),
    clock: new FakeClock(),
    ids,
    logger: new RecordingLogger(),
    config: {
      apiKey: API_KEY,
      tenantId: asTenantId(uuidFor("t")),
      botVersionId: asBotVersionId(uuidFor("b")),
      corsOrigins: [ORIGIN],
      sseHeartbeatMs: 10_000,
    },
    console: consoleDeps,
  });
  open = app;
  const call = async (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    opts: { user?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...auth,
        ...(opts.user === undefined ? {} : { "x-user-id": opts.user }),
        ...opts.headers,
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      json: res.json() as { data?: any; error?: { code: string; message: string } },
    };
  };
  const register = async (company: string, email: string) => {
    const r = await call("POST", "/auth/register", {
      body: { company, email, password: "password-1" },
    });
    return { userId: r.json.data.user.id as string, companyId: r.json.data.company.id as string };
  };
  return {
    app,
    call,
    register,
    store,
    persistence,
    secrets: consoleDeps.secrets,
    rootId: root.value.id,
  };
}

describe("auth", () => {
  it("registers a pending company and never returns the password hash", async () => {
    const { call } = await setup();
    const r = await call("POST", "/auth/register", {
      body: { company: "Acme", email: "ana@acme.co", password: "password-1" },
    });
    expect(r.status).toBe(201);
    expect(r.json.data.company).toMatchObject({
      name: "Acme",
      status: "pending",
      cap: { rpm: 300, monthly_tokens: 2_000_000 },
    });
    expect(r.json.data.user).toMatchObject({ email: "ana@acme.co", role: "company" });
    expect(JSON.stringify(r.json)).not.toMatch(/password|hash/i);
  });

  it("answers 409 CONFLICT for a taken email and 422 for bad input", async () => {
    const { call, register } = await setup();
    await register("Acme", "ana@acme.co");
    const dup = await call("POST", "/auth/register", {
      body: { company: "Other", email: "ANA@acme.co", password: "password-1" },
    });
    expect([dup.status, dup.json.error?.code]).toEqual([409, "CONFLICT"]);
    const bad = await call("POST", "/auth/register", {
      body: { company: "X", email: "nope", password: "password-1" },
    });
    expect(bad.status).toBe(422);
  });

  it("logs in, and gives the same 401 for a wrong password and an unknown email", async () => {
    const { call, register } = await setup();
    await register("Acme", "ana@acme.co");
    const ok = await call("POST", "/auth/login", {
      body: { email: "ana@acme.co", password: "password-1" },
    });
    expect(ok.status).toBe(200);
    expect(ok.json.data.company.name).toBe("Acme");
    const wrong = await call("POST", "/auth/login", {
      body: { email: "ana@acme.co", password: "nope-nope" },
    });
    const ghost = await call("POST", "/auth/login", {
      body: { email: "ghost@acme.co", password: "password-1" },
    });
    expect(wrong.status).toBe(401);
    expect(wrong.json.error).toEqual(ghost.json.error);
  });

  it("blocks an email after 10 failed attempts with 429, even for the right password", async () => {
    const { call, register } = await setup();
    await register("Acme", "ana@acme.co");
    for (let i = 0; i < 10; i += 1) {
      expect(
        (
          await call("POST", "/auth/login", {
            body: { email: "ana@acme.co", password: "wrong-pass" },
          })
        ).status,
      ).toBe(401);
    }
    const blocked = await call("POST", "/auth/login", {
      body: { email: "ana@acme.co", password: "password-1" },
    });
    expect([blocked.status, blocked.json.error?.code]).toEqual([429, "RATE_LIMIT_EXCEEDED"]);
  });

  it("needs the shared key AND a known user for everything else", async () => {
    const { app, call, register } = await setup();
    const noKey = await app.inject({ method: "GET", url: "/api/v1/me" });
    expect(noKey.statusCode).toBe(401);
    expect((await call("GET", "/me")).status).toBe(401);
    expect((await call("GET", "/me", { user: "not-a-uuid" })).status).toBe(401);
    expect(
      (await call("GET", "/me", { user: "00000000-0000-4000-8000-0000000000ff" })).status,
    ).toBe(401);
    const { userId } = await register("Acme", "ana@acme.co");
    expect((await call("GET", "/me", { user: userId })).json.data.user.email).toBe("ana@acme.co");
  });
});

describe("platform team and company scope", () => {
  it("a company user gets 404 on platform routes; staff reach them", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    for (const [method, url] of [
      ["GET", "/companies"],
      ["GET", "/log"],
      ["POST", `/companies/${ana.companyId}/approve`],
    ] as const) {
      expect((await call(method, url, { user: ana.userId })).status).toBe(404);
    }
    const list = await call("GET", "/companies", { user: rootId });
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(1);
    expect((await call("GET", "/log", { user: rootId })).json.data[0].text).toBe(
      "Acme pidió acceso",
    );
  });

  it("runs the approval flow end to end and the company sees its notice", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const approved = await call("POST", `/companies/${ana.companyId}/approve`, {
      user: rootId,
      body: { cap: { rpm: 30, monthly_tokens: 1000 } },
    });
    expect(approved.json.data).toMatchObject({
      status: "approved",
      notice: "approved",
      cap: { rpm: 30, monthly_tokens: 1000 },
    });
    const mine = await call("GET", "/company", { user: ana.userId });
    expect(mine.json.data.notice).toBe("approved");
    expect(
      (await call("POST", "/company/acknowledge", { user: ana.userId })).json.data.notice,
    ).toBeNull();
    expect(
      (
        await call("POST", `/companies/${ana.companyId}/suspend`, {
          user: rootId,
          body: { reason: "Over limit" },
        })
      ).json.data.status,
    ).toBe("suspended");
  });

  it("saves rules clamped under the ceiling and provider info without the key", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    await call("POST", `/companies/${ana.companyId}/approve`, {
      user: rootId,
      body: { cap: { rpm: 30, monthly_tokens: 1000 } },
    });
    const rules = await call("PUT", "/company/rules", {
      user: ana.userId,
      body: {
        rules: {
          only_my_business: true,
          no_prices: false,
          handoff: false,
          hide_personal_data: true,
          extra: "Be brief",
        },
        limits: { rpm: 500, monthly_tokens: 400 },
      },
    });
    expect(rules.json.data).toMatchObject({
      rules: { only_my_business: true, extra: "Be brief" },
      limits: { rpm: 30, monthly_tokens: 400 },
    });
    const byok = await call("PUT", "/company/byok", {
      user: ana.userId,
      body: { provider: "google", model: "gemini-3-flash", secret: "AIza-PRIVATE-9f2c" },
    });
    expect(byok.json.data.byok).toMatchObject({ provider: "google", last4: "9f2c" });
    expect(JSON.stringify(byok.json)).not.toContain("PRIVATE");
    expect((await call("DELETE", "/company/byok", { user: ana.userId })).json.data.byok).toBeNull();
  });
});

describe("keys", () => {
  it("returns the secret only on creation, lists without it, and isolates companies", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const leo = await register("Nubex", "leo@nubex.io");
    for (const c of [ana, leo])
      await call("POST", `/companies/${c.companyId}/approve`, { user: rootId });

    const made = await call("POST", "/keys", {
      user: ana.userId,
      body: { label: "Production", company_id: leo.companyId },
    });
    expect(made.status).toBe(201);
    expect(made.json.data.secret).toMatch(/^mk_live_/);
    expect(made.json.data.key).toMatchObject({
      company_id: ana.companyId,
      label: "Production",
      created_by: "company",
    });

    const list = await call("GET", "/keys", { user: ana.userId });
    expect(list.json.data).toHaveLength(1);
    expect(JSON.stringify(list.json)).not.toContain(made.json.data.secret);
    expect(JSON.stringify(list.json)).not.toMatch(/key_hash|keyHash/);

    expect(
      (await call("POST", `/keys/${made.json.data.key.id}/revoke`, { user: leo.userId })).status,
    ).toBe(404);
    const revoked = await call("POST", `/keys/${made.json.data.key.id}/revoke`, {
      user: ana.userId,
    });
    expect(revoked.json.data.revoked_at).not.toBeNull();
    expect((await call("GET", "/keys", { user: rootId })).json.data).toHaveLength(1);
  });

  it("staff issue a key for a given company; an unapproved company gets none", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    expect(
      (
        await call("POST", "/keys", {
          user: rootId,
          body: { company_id: ana.companyId, label: "x" },
        })
      ).status,
    ).toBe(422);
    await call("POST", `/companies/${ana.companyId}/approve`, { user: rootId });
    const made = await call("POST", "/keys", {
      user: rootId,
      body: { company_id: ana.companyId, label: "x" },
    });
    expect(made.json.data.key.created_by).toBe("super");
  });
});

describe("settings and CORS", () => {
  it("keeps settings per user", async () => {
    const { call, register } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const leo = await register("Nubex", "leo@nubex.io");
    expect((await call("GET", "/me/settings", { user: ana.userId })).json.data.settings).toBeNull();
    await call("PUT", "/me/settings", {
      user: ana.userId,
      body: { settings: { tone: "calmado" } },
    });
    expect((await call("GET", "/me/settings", { user: ana.userId })).json.data.settings).toEqual({
      tone: "calmado",
    });
    expect((await call("GET", "/me/settings", { user: leo.userId })).json.data.settings).toBeNull();
    expect(
      (await call("PUT", "/me/settings", { user: ana.userId, body: { settings: "x" } })).status,
    ).toBe(422);
  });

  it("allows PUT, PATCH and DELETE in the preflight", async () => {
    const { app } = await setup();
    const res = await app.inject({
      method: "OPTIONS",
      url: "/api/v1/company/rules",
      headers: { origin: ORIGIN },
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-methods"]).toBe(
      "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    );
  });

  it("without console deps the routes do not exist (the chat-only API is unchanged)", async () => {
    const bare = buildApp({
      persistence: new InMemoryPersistence(),
      queue: new InMemoryRunQueue(),
      events: new InMemoryEventBus(),
      clock: new FakeClock(),
      ids: { next: () => uuidFor("x") },
      logger: new RecordingLogger(),
      config: {
        apiKey: API_KEY,
        tenantId: asTenantId(uuidFor("t")),
        botVersionId: asBotVersionId(uuidFor("b")),
        corsOrigins: [],
        sseHeartbeatMs: 1000,
      },
    });
    expect(
      (await bare.inject({ method: "POST", url: "/api/v1/auth/login", headers: auth, payload: {} }))
        .statusCode,
    ).toBe(404);
    await bare.close();
  });
});

describe("conversations belong to their user", () => {
  it("lists, renames and reads only the owner's threads; others and anonymous get 404", async () => {
    const { call, register } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const leo = await register("Nubex", "leo@nubex.io");

    const made = await call("POST", "/conversations", { user: ana.userId });
    expect(made.status).toBe(201);
    const id = made.json.data.id as string;
    const sent = await call("POST", `/conversations/${id}/messages`, {
      user: ana.userId,
      body: { text: "hola" },
    });
    expect(sent.status).toBe(202);
    const runId = sent.json.data.run.id as string;

    expect(
      (
        await call("PATCH", `/conversations/${id}`, {
          user: ana.userId,
          body: { title: "  Mi chat " },
        })
      ).json.data.title,
    ).toBe("Mi chat");
    const list = await call("GET", "/conversations", { user: ana.userId });
    expect(list.json.data).toMatchObject([{ id, title: "Mi chat" }]);
    expect(list.json.data[0].updated_at).toEqual(expect.any(String));
    expect((await call("GET", "/conversations", { user: leo.userId })).json.data).toEqual([]);

    const mine = await call("GET", `/conversations/${id}/messages`, { user: ana.userId });
    expect(mine.json.data).toMatchObject([{ role: "user" }]);

    for (const who of [leo.userId, undefined]) {
      for (const [method, url, body] of [
        ["GET", `/conversations/${id}/messages`, undefined],
        ["POST", `/conversations/${id}/messages`, { text: "hi" }],
        ["PATCH", `/conversations/${id}`, { title: "stolen" }],
        ["GET", `/runs/${runId}`, undefined],
        ["POST", `/runs/${runId}/cancel`, undefined],
        ["GET", `/runs/${runId}/events`, undefined],
      ] as const) {
        const r = await call(method, url, {
          ...(who === undefined ? {} : { user: who }),
          ...(body === undefined ? {} : { body }),
        });
        expect([method, url, r.status]).toEqual([method, url, 404]);
      }
    }
    expect((await call("GET", `/runs/${runId}`, { user: ana.userId })).status).toBe(200);
    expect((await call("GET", "/conversations")).status).toBe(401);
  });

  it("rejects a title that is empty or too long, and an unknown user header", async () => {
    const { call, register } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const id = (await call("POST", "/conversations", { user: ana.userId })).json.data.id as string;
    for (const title of ["", "   ", "x".repeat(121), 5]) {
      expect(
        (await call("PATCH", `/conversations/${id}`, { user: ana.userId, body: { title } })).status,
      ).toBe(422);
    }
    expect(
      (await call("POST", "/conversations", { user: "00000000-0000-4000-8000-0000000000ff" }))
        .status,
    ).toBe(401);
  });

  it("threads made without a user stay reachable without one (the chat-only API is unchanged)", async () => {
    const { call } = await setup();
    const id = (await call("POST", "/conversations")).json.data.id as string;
    expect((await call("GET", `/conversations/${id}/messages`)).status).toBe(200);
  });
});

describe("deleting a conversation", () => {
  it("lets only the owner delete it, for good, and leaves their other threads", async () => {
    const { call, register } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const leo = await register("Nubex", "leo@nubex.io");
    const gone = (await call("POST", "/conversations", { user: ana.userId })).json.data
      .id as string;
    const kept = (await call("POST", "/conversations", { user: ana.userId })).json.data
      .id as string;
    await call("POST", `/conversations/${gone}/messages`, {
      user: ana.userId,
      body: { text: "hola" },
    });

    for (const who of [leo.userId, undefined]) {
      const r = await call(
        "DELETE",
        `/conversations/${gone}`,
        who === undefined ? {} : { user: who },
      );
      expect(r.status).toBe(404);
    }
    expect(
      (await call("GET", `/conversations/${gone}/messages`, { user: ana.userId })).status,
    ).toBe(200);

    const done = await call("DELETE", `/conversations/${gone}`, { user: ana.userId });
    expect([done.status, done.json.data]).toEqual([200, { id: gone, deleted: true }]);
    expect(
      (await call("GET", `/conversations/${gone}/messages`, { user: ana.userId })).status,
    ).toBe(404);
    expect((await call("DELETE", `/conversations/${gone}`, { user: ana.userId })).status).toBe(404);
    const list = await call("GET", "/conversations", { user: ana.userId });
    expect((list.json.data as { id: string }[]).map((c) => c.id)).toEqual([kept]);
  });
});

describe("user management over HTTP", () => {
  it("lists accounts for the platform team only, without ever exposing a password hash", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const list = await call("GET", "/users", { user: rootId });
    expect(list.status).toBe(200);
    expect(list.json.data).toHaveLength(2);
    expect(list.json.data).toContainEqual(
      expect.objectContaining({
        email: "ana@acme.co",
        role: "company",
        company_name: "Acme",
        disabled: false,
      }),
    );
    expect(JSON.stringify(list.json)).not.toMatch(/password|hash/i);
    expect((await call("GET", "/users", { user: ana.userId })).status).toBe(404);
    expect((await call("GET", "/users")).status).toBe(401);
  });

  it("creates a platform account that can then sign in, and refuses a company user doing it", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    const made = await call("POST", "/users", {
      user: rootId,
      body: { email: "second@musk.ai", password: "password-9" },
    });
    expect([made.status, made.json.data.role, made.json.data.company_id]).toEqual([
      201,
      "super",
      null,
    ]);
    expect(
      (
        await call("POST", "/auth/login", {
          body: { email: "second@musk.ai", password: "password-9" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/users", {
          user: rootId,
          body: { email: "second@musk.ai", password: "password-9" },
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await call("POST", "/users", {
          user: rootId,
          body: { email: "x@musk.ai", password: "short" },
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await call("POST", "/users", {
          user: ana.userId,
          body: { email: "evil@acme.co", password: "password-9" },
        })
      ).status,
    ).toBe(404);
  });

  it("turning an account off blocks it at once: login and every call with its old session", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    expect((await call("GET", "/me", { user: ana.userId })).status).toBe(200);
    const convId = (await call("POST", "/conversations", { user: ana.userId })).json.data
      .id as string;

    const off = await call("POST", `/users/${ana.userId}/disable`, { user: rootId });
    expect([off.status, off.json.data.disabled]).toEqual([200, true]);
    expect((await call("GET", "/me", { user: ana.userId })).status).toBe(401);
    expect(
      (await call("GET", `/conversations/${convId}/messages`, { user: ana.userId })).status,
    ).toBe(401);
    const login = await call("POST", "/auth/login", {
      body: { email: "ana@acme.co", password: "password-1" },
    });
    expect([login.status, login.json.error?.message]).toEqual([
      401,
      "Correo o contraseña incorrectos.",
    ]);

    expect(
      (await call("POST", `/users/${ana.userId}/enable`, { user: rootId })).json.data.disabled,
    ).toBe(false);
    expect((await call("GET", "/me", { user: ana.userId })).status).toBe(200);
  });

  it("refuses to turn off your own account or the last active platform account", async () => {
    const { call, rootId } = await setup();
    const self = await call("POST", `/users/${rootId}/disable`, { user: rootId });
    expect(self.status).toBe(422);
  });

  it("resets a password for the platform team and changes one's own with the current one", async () => {
    const { call, register, rootId } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    expect(
      (
        await call("POST", `/users/${ana.userId}/password`, {
          user: ana.userId,
          body: { password: "hijacked-pass" },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call("POST", `/users/${ana.userId}/password`, {
          user: rootId,
          body: { password: "reset-by-team-1" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await call("POST", "/auth/login", {
          body: { email: "ana@acme.co", password: "reset-by-team-1" },
        })
      ).status,
    ).toBe(200);

    const wrong = await call("POST", "/me/password", {
      user: ana.userId,
      body: { current_password: "nope-nope-1", new_password: "mine-now-12345" },
    });
    expect(wrong.status).toBe(422);
    const ok = await call("POST", "/me/password", {
      user: ana.userId,
      body: { current_password: "reset-by-team-1", new_password: "mine-now-12345" },
    });
    expect([ok.status, ok.json.data]).toEqual([200, { changed: true }]);
    expect(
      (
        await call("POST", "/auth/login", {
          body: { email: "ana@acme.co", password: "mine-now-12345" },
        })
      ).status,
    ).toBe(200);
    expect(
      (await call("POST", "/me/password", { body: { current_password: "x", new_password: "y" } }))
        .status,
    ).toBe(401);
  });
});

describe("provider key over HTTP", () => {
  it("stores the key encrypted, answers with the last four only, and removes it on delete", async () => {
    const { call, register, rootId, store } = await setup();
    const ana = await register("Acme", "ana@acme.co");
    await call("POST", `/companies/${ana.companyId}/approve`, { user: rootId });
    const saved = await call("PUT", "/company/byok", {
      user: ana.userId,
      body: { provider: "google", model: "gemini-3-flash", secret: "AIza-PRIVATE-KEY-9f2c" },
    });
    expect(saved.status).toBe(200);
    expect(saved.json.data.byok).toMatchObject({ provider: "google", last4: "9f2c" });
    expect(JSON.stringify(saved.json)).not.toContain("PRIVATE");

    const sealed = (await store.getByokSecret(ana.companyId)) ?? "";
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(sealed).not.toContain("PRIVATE");
    for (const read of ["/company", "/companies", "/me"]) {
      const as = read === "/companies" ? rootId : ana.userId;
      expect(JSON.stringify((await call("GET", read, { user: as })).json)).not.toContain("PRIVATE");
    }

    expect((await call("DELETE", "/company/byok", { user: ana.userId })).json.data.byok).toBeNull();
    expect(await store.getByokSecret(ana.companyId)).toBeUndefined();
  });
});

describe("skills", () => {
  const body = {
    slug: "update_service",
    description:
      "Updates a service. Use it when the person changes the address of a request they made. Do not use it to create one.",
    url: "https://api.example.com/v1/services/{id}",
    kind: "http",
    method: "PUT",
    auth: "user_token",
    input_schema: {
      type: "object",
      additionalProperties: false,
      properties: { id: { type: "string" }, address: { type: "string" } },
      required: ["id", "address"],
    },
  };

  async function approved() {
    const w = await setup();
    const ana = await w.register("Acme", "ana@acme.co");
    const bob = await w.register("Nubex", "bob@nubex.co");
    for (const c of [ana, bob]) {
      await w.call("POST", `/companies/${c.companyId}/approve`, { user: w.rootId });
    }
    return { ...w, ana, bob };
  }

  it("creates, lists, updates, tests, rotates and deletes a skill, showing the secret only once", async () => {
    const { call, ana } = await approved();
    const created = await call("POST", "/skills", { user: ana.userId, body });
    expect(created.status).toBe(201);
    expect(created.json.data.secret).toMatch(/^whsec_/);
    expect(created.json.data.skill).toMatchObject({
      slug: "update_service",
      kind: "http",
      method: "PUT",
      access: "write",
      auth: "user_token",
      version: 1,
      enabled: true,
      input_schema: body.input_schema,
    });
    const id = created.json.data.skill.id as string;

    const list = await call("GET", "/skills", { user: ana.userId });
    expect(list.json.data).toHaveLength(1);
    expect(JSON.stringify(list.json)).not.toMatch(/whsec_|secret|sealed/i);

    const updated = await call("PATCH", `/skills/${id}`, {
      user: ana.userId,
      body: { method: "PATCH", enabled: false },
    });
    expect(updated.json.data.skill).toMatchObject({ method: "PATCH", enabled: false, version: 2 });

    const tested = await call("POST", `/skills/${id}/test`, {
      user: ana.userId,
      body: { arguments: { id: "1", address: "x" } },
    });
    expect(tested.json.data).toEqual({
      ok: true,
      status: 201,
      duration_ms: 5,
      message: '{"id":7}',
    });

    const rotated = await call("POST", `/skills/${id}/rotate-secret`, { user: ana.userId });
    expect(rotated.json.data.secret).toMatch(/^whsec_/);
    expect(rotated.json.data.secret).not.toBe(created.json.data.secret);
    expect(JSON.stringify(rotated.json.data.skill)).not.toMatch(/whsec_|sealed/i);

    expect((await call("DELETE", `/skills/${id}`, { user: ana.userId })).status).toBe(200);
    expect((await call("GET", "/skills", { user: ana.userId })).json.data).toEqual([]);
  });

  it("shows whether a skill asks for confirmation, and refuses to switch it off for a write with the person's credential", async () => {
    const { call, ana } = await approved();
    const created = await call("POST", "/skills", { user: ana.userId, body });
    expect(created.json.data.skill.confirm).toBe(true);
    const off = await call("POST", "/skills", {
      user: ana.userId,
      body: { ...body, slug: "second_one", confirm: false },
    });
    expect([off.status, off.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    const signed = await call("POST", "/skills", {
      user: ana.userId,
      body: { ...body, slug: "signed_one", auth: "none", confirm: false },
    });
    expect(signed.json.data.skill.confirm).toBe(false);
  });

  it("answers 422 for a skill that can never work, naming the field", async () => {
    const { call, ana } = await approved();
    const r = await call("POST", "/skills", {
      user: ana.userId,
      body: { ...body, url: "https://api.example.com/v1/{missing}" },
    });
    expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
  });

  it("keeps a company's skills from another company and from an anonymous caller", async () => {
    const { call, ana, bob } = await approved();
    const created = await call("POST", "/skills", { user: ana.userId, body });
    const id = created.json.data.skill.id as string;
    expect((await call("GET", "/skills", { user: bob.userId })).json.data).toEqual([]);
    for (const [method, url] of [
      ["PATCH", `/skills/${id}`],
      ["DELETE", `/skills/${id}`],
      ["POST", `/skills/${id}/test`],
      ["POST", `/skills/${id}/rotate-secret`],
    ] as const) {
      const r = await call(method, url, { user: bob.userId, body: {} });
      expect([method, r.status]).toEqual([method, 404]);
    }
    const anon = await call("GET", "/skills");
    expect(anon.status).toBe(401);
  });
});

describe("who is talking", () => {
  const TENANT = asTenantId(uuidFor("t"));

  async function conversationOf(w: Awaited<ReturnType<typeof setup>>, id: string) {
    return w.persistence.withTenant(TENANT, (r) => r.conversations.get(id as never));
  }

  it("remembers the id the company gives for the person, with or without their credential", async () => {
    const w = await setup();
    const alone = await w.call("POST", "/conversations", { body: { end_user: { id: "45" } } });
    expect(alone.status).toBe(201);
    expect(await conversationOf(w, alone.json.data.id as string)).toMatchObject({
      endUserId: "45",
    });

    const both = await w.call("POST", "/conversations", {
      body: { end_user: { id: "46", token: "1|person-token-abcdef" } },
    });
    expect(both.status).toBe(201);
    expect(await conversationOf(w, both.json.data.id as string)).toMatchObject({ endUserId: "46" });
    expect(JSON.stringify(both.json)).not.toContain("person-token");
  });

  it("stores no person for a conversation that was not given one", async () => {
    const w = await setup();
    const anon = await w.call("POST", "/conversations");
    expect(anon.status).toBe(201);
    expect(await conversationOf(w, anon.json.data.id as string)).not.toHaveProperty("endUserId");
  });

  it("keeps a whole-number id as text, so a company that already sends one is not broken", async () => {
    const w = await setup();
    const sent = await w.call("POST", "/conversations", {
      body: { end_user: { id: 45, token: "1|person-token-abcdef" } },
    });
    expect(sent.status).toBe(201);
    expect(await conversationOf(w, sent.json.data.id as string)).toMatchObject({ endUserId: "45" });
  });

  it("answers 422 naming the field for an id that is not acceptable", async () => {
    const w = await setup();
    for (const id of ["", "x".repeat(129), null, {}, 4.5, -1, true]) {
      const r = await w.call("POST", "/conversations", { body: { end_user: { id } } });
      expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
      expect(r.json.error?.message).toMatch(/^end_user\.id /);
    }
  });

  it("still asks for a token when end_user carries neither an id nor a token", async () => {
    const w = await setup();
    const r = await w.call("POST", "/conversations", { body: { end_user: {} } });
    expect([r.status, r.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    expect(r.json.error?.message).toBe("end_user.token must be a string");
  });
});

describe("the person's credential", () => {
  const TOKEN = "1|person-token-abcdef";

  async function stored(w: Awaited<ReturnType<typeof setup>>, conversationId: string) {
    const found = await w.persistence.withTenant(asTenantId(uuidFor("t")), (r) =>
      r.endUserCredentials.get(conversationId as never),
    );
    return found === undefined ? undefined : w.secrets?.open(found.sealed, conversationId);
  }

  it("keeps the credential sent when a conversation starts, sealed, and never shows it again", async () => {
    const w = await setup();
    const created = await w.call("POST", "/conversations", {
      body: { end_user: { token: TOKEN } },
    });
    expect(created.status).toBe(201);
    const id = created.json.data.id as string;
    expect(JSON.stringify(created.json)).not.toContain(TOKEN);
    expect(await stored(w, id)).toBe(TOKEN);
    await w.call("POST", `/conversations/${id}/messages`, { body: { text: "hola" } });
    for (const read of [`/conversations/${id}/messages`, `/conversations/${id}`]) {
      expect(JSON.stringify((await w.call("GET", read)).json)).not.toContain(TOKEN);
    }
  });

  it("replaces it with the one that comes with a message, and keeps it when a message brings none", async () => {
    const w = await setup();
    const id = (await w.call("POST", "/conversations", { body: { end_user: { token: TOKEN } } }))
      .json.data.id as string;
    await w.call("POST", `/conversations/${id}/messages`, { body: { text: "uno" } });
    expect(await stored(w, id)).toBe(TOKEN);
    const next = await w.call("POST", `/conversations/${id}/messages`, {
      body: { text: "dos", end_user: { token: "2|second-token-xyz" } },
    });
    expect(next.status).toBe(202);
    expect(JSON.stringify(next.json)).not.toContain("second-token");
    expect(await stored(w, id)).toBe("2|second-token-xyz");
  });

  it("answers 422 naming the field, and changes nothing, for a credential that is not acceptable", async () => {
    const w = await setup();
    const id = (await w.call("POST", "/conversations", { body: { end_user: { token: TOKEN } } }))
      .json.data.id as string;
    const cases: [unknown, string][] = [
      [{ token: "has spaces in it" }, "end_user.token"],
      [{ token: 123 }, "end_user.token"],
      [{}, "end_user.token"],
      [{ token: "good-token-1234", expires_at: "not a date" }, "end_user.expires_at"],
      [{ token: "good-token-1234", expires_at: "2001-01-01T00:00:00Z" }, "end_user.expires_at"],
      ["a string", "end_user"],
    ];
    for (const [end_user, field] of cases) {
      const r = await w.call("POST", `/conversations/${id}/messages`, {
        body: { text: "hola", end_user },
      });
      expect([field, r.status, r.json.error?.code]).toEqual([field, 422, "VALIDATION_FAILED"]);
      expect(JSON.stringify(r.json)).not.toContain("has spaces");
    }
    expect(await stored(w, id)).toBe(TOKEN);
  });

  it("works as before without one", async () => {
    const w = await setup();
    const created = await w.call("POST", "/conversations");
    expect(created.status).toBe(201);
    expect(await stored(w, created.json.data.id as string)).toBeUndefined();
  });

  it("is removed with the conversation", async () => {
    const w = await setup();
    const id = (await w.call("POST", "/conversations", { body: { end_user: { token: TOKEN } } }))
      .json.data.id as string;
    await w.call("DELETE", `/conversations/${id}`);
    expect(await stored(w, id)).toBeUndefined();
  });
});

describe("apps", () => {
  async function approved() {
    const w = await setup();
    const ana = await w.register("Acme", "ana@acme.co");
    const bob = await w.register("Nubex", "bob@nubex.co");
    for (const c of [ana, bob]) {
      await w.call("POST", `/companies/${c.companyId}/approve`, { user: w.rootId });
    }
    return { ...w, ana, bob };
  }

  it("creates, lists, reads and configures an app, in snake_case", async () => {
    const { call, ana } = await approved();
    const made = await call("POST", "/apps", { user: ana.userId, body: { name: "Tienda" } });
    expect(made.status).toBe(201);
    expect(made.json.data).toMatchObject({
      name: "Tienda",
      config: {
        ai: null,
        know: null,
        rules: null,
        skills: null,
        rules_set: null,
        sources: null,
        layout: null,
      },
    });
    const id = made.json.data.id as string;
    const config = {
      ai: "openai",
      know: true,
      rules: true,
      skills: false,
      rules_set: {
        only_my_business: true,
        no_prices: false,
        handoff: true,
        hide_personal_data: true,
        extra: "Habla de usted.",
      },
      sources: ["web-1"],
      layout: { pos: { app: { x: 1, y: 2 } }, lv: 2 },
    };
    const changed = await call("PATCH", `/apps/${id}`, {
      user: ana.userId,
      body: { name: "Tienda online", config },
    });
    expect(changed.status).toBe(200);
    expect(changed.json.data).toMatchObject({ id, name: "Tienda online", config });
    expect((await call("GET", `/apps/${id}`, { user: ana.userId })).json.data).toEqual(
      changed.json.data,
    );
    const list = await call("GET", "/apps", { user: ana.userId });
    expect((list.json.data as { id: string }[]).map((a) => a.id)).toEqual([id]);
  });

  it("answers 422 naming the field, and 404 for another company's app or an anonymous caller", async () => {
    const { call, ana, bob, app } = await approved();
    const made = await call("POST", "/apps", { user: ana.userId, body: { name: "Tienda" } });
    const id = made.json.data.id as string;
    const bad = await call("PATCH", `/apps/${id}`, {
      user: ana.userId,
      body: { config: { ai: "nope" } },
    });
    expect([bad.status, bad.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    expect((bad.json.error as any).details).toEqual({ fields: ["config.ai"] });
    expect((await call("POST", "/apps", { user: ana.userId, body: {} })).status).toBe(422);
    expect((await call("GET", `/apps/${id}`, { user: bob.userId })).status).toBe(404);
    expect(
      (await call("PATCH", `/apps/${id}`, { user: bob.userId, body: { name: "Mía" } })).status,
    ).toBe(404);
    expect((await call("GET", "/apps", { user: bob.userId })).json.data).toEqual([]);
    const anonymous = await app.inject({ method: "GET", url: "/api/v1/apps" });
    expect(anonymous.statusCode).toBe(401);
  });

  it("creates keys and skills inside an app and lists the skills of one app", async () => {
    const { call, ana, bob } = await approved();
    const tienda = (await call("POST", "/apps", { user: ana.userId, body: { name: "Tienda" } }))
      .json.data.id as string;
    const ajena = (await call("POST", "/apps", { user: bob.userId, body: { name: "Ajena" } })).json
      .data.id as string;
    const key = await call("POST", "/keys", {
      user: ana.userId,
      body: { label: "Producción", app_id: tienda },
    });
    expect([key.status, key.json.data.key.app_id]).toEqual([201, tienda]);
    const loose = await call("POST", "/keys", { user: ana.userId, body: { label: "Suelta" } });
    expect(loose.json.data.key.app_id).toBeNull();
    expect(
      (await call("POST", "/keys", { user: ana.userId, body: { label: "x", app_id: ajena } }))
        .status,
    ).toBe(404);

    const skill = {
      slug: "crear_servicio",
      description:
        "Crea un servicio. Úsala cuando la persona pida una grúa y dé su dirección. No la uses para consultar.",
      url: "https://sos.example.com/hooks/crear",
      input_schema: {
        type: "object",
        additionalProperties: false,
        properties: { address: { type: "string" } },
        required: ["address"],
      },
    };
    const made = await call("POST", "/skills", {
      user: ana.userId,
      body: { ...skill, app_id: tienda, rule: "Pide la dirección completa." },
    });
    expect(made.status).toBe(201);
    expect(made.json.data.skill).toMatchObject({
      app_id: tienda,
      rule: "Pide la dirección completa.",
    });
    await call("POST", "/skills", { user: ana.userId, body: { ...skill, slug: "suelta" } });
    const ofTienda = await call("GET", `/skills?app_id=${tienda}`, { user: ana.userId });
    expect((ofTienda.json.data as { slug: string }[]).map((s) => s.slug)).toEqual([
      "crear_servicio",
    ]);
    expect((await call("GET", "/skills", { user: ana.userId })).json.data).toHaveLength(2);
    expect((await call("GET", `/skills?app_id=${ajena}`, { user: ana.userId })).status).toBe(404);
    const edited = await call("PATCH", `/skills/${made.json.data.skill.id}`, {
      user: ana.userId,
      body: { rule: "" },
    });
    expect(edited.json.data.skill).toMatchObject({ app_id: tienda, rule: null });
    expect(
      (
        await call("POST", "/skills", {
          user: ana.userId,
          body: { ...skill, slug: "otra", app_id: ajena },
        })
      ).status,
    ).toBe(404);
  });
});
