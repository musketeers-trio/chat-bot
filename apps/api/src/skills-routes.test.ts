/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any, @typescript-eslint/restrict-template-expressions -- res.json() is untyped by design; these tests read response bodies directly */
import { AesGcmSecretBox } from "@chatbot/adapters-crypto";
import {
  NodeSigningSecretGenerator,
  SafeEgressClient,
  StandardWebhookSigner,
  verifyWebhook,
} from "@chatbot/adapters-egress";
import { HttpSkillInvoker } from "@chatbot/adapters-skills";
import { createSuperUser, type ConsoleDeps } from "@chatbot/application";
import { asBotVersionId, asTenantId } from "@chatbot/domain";
import { DEFAULT_PROVIDER_CATALOG } from "@chatbot/ports";
import {
  FakeClock,
  InMemoryConsoleStore,
  InMemoryEventBus,
  InMemoryPersistence,
  InMemoryRunQueue,
  InMemoryProviderCatalog,
  InMemorySkillRegistry,
  RecordingLogger,
  fakePasswordHasher,
  uuidFor,
} from "@chatbot/ports/testing";
import type { FastifyInstance } from "fastify";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "./app";

const API_KEY = "test-api-key-0123456789";
const auth = { authorization: `Bearer ${API_KEY}` };

const schema = {
  type: "object",
  additionalProperties: false,
  properties: { address: { type: "string" }, notes: { type: ["string", "null"] } },
  required: ["address", "notes"],
};
const skillBody = {
  slug: "crear_servicio",
  description:
    "Crea un servicio en SOS. Úsala cuando la persona pida una grúa y ya dé su dirección. No la uses para consultar.",
  url: "https://sos.example.com/hooks/crear",
  input_schema: schema,
};

const GOOGLE_MODELS = [
  ...(DEFAULT_PROVIDER_CATALOG.find((p) => p.provider === "google")?.models ?? []),
];
const probed: { provider: string; model: string; apiKey: string }[] = [];
let app: FastifyInstance | undefined;
let server: Server | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
  const open = server;
  if (open !== undefined) {
    await new Promise<void>((resolve) => {
      open.close(() => {
        resolve();
      });
    });
  }
  server = undefined;
});

async function setup() {
  probed.length = 0;
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  const clock = { now: () => Date.now() as never };
  const deps: ConsoleDeps = {
    store: new InMemoryConsoleStore(),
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
    providers: new InMemoryProviderCatalog(),
    probe: {
      listModels: () =>
        Promise.resolve({ ok: true, models: ["gemini-3.5-flash", "gemini-3.4-flash"] }),
      probe: (input) => {
        probed.push(input);
        return Promise.resolve(
          input.apiKey.includes("BAD")
            ? {
                ok: false,
                durationMs: 3,
                code: "LLM_KEY_INVALID",
                message: "The model provider rejected the API key",
                details: {
                  provider: "google",
                  provider_status: 400,
                  provider_message: "API key not valid",
                },
              }
            : { ok: true, durationMs: 11 },
        );
      },
    },
    skills: {
      registry: new InMemorySkillRegistry(),
      secretGenerator: new NodeSigningSecretGenerator(),
      allowLocalUrls: true,
      invoker: new HttpSkillInvoker({
        egress: new SafeEgressClient({ allowLocal: true }),
        signer: new StandardWebhookSigner(),
        clock,
      }),
    },
    clock: new FakeClock(),
    ids,
  };
  const root = await createSuperUser(deps, { email: "root@musk.ai", password: "password-root" });
  if (!root.ok) throw new Error("setup failed");
  app = buildApp({
    persistence: new InMemoryPersistence(),
    queue: new InMemoryRunQueue(),
    events: new InMemoryEventBus(),
    clock: new FakeClock(),
    ids,
    logger: new RecordingLogger(),
    config: {
      apiKey: API_KEY,
      tenantId: asTenantId(uuidFor("t")),
      botVersionId: asBotVersionId(uuidFor("b")),
      corsOrigins: [],
      sseHeartbeatMs: 10_000,
    },
    console: deps,
  });
  const live = app;
  const call = async (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    opts: { user?: string; body?: unknown; token?: string } = {},
  ) => {
    const res = await live.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        authorization: opts.token === undefined ? auth.authorization : `Bearer ${opts.token}`,
        ...(opts.user === undefined ? {} : { "x-user-id": opts.user }),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      body: res.body,
      json: res.json() as {
        data?: any;
        error?: { code: string; message: string; details?: { fields?: string[] } };
      },
    };
  };
  const company = async (name: string, email: string) => {
    const r = await call("POST", "/auth/register", {
      body: { company: name, email, password: "password-1" },
    });
    const ids2 = {
      userId: r.json.data.user.id as string,
      companyId: r.json.data.company.id as string,
    };
    await call("POST", `/companies/${ids2.companyId}/approve`, { user: root.value.id });
    return ids2;
  };
  return { call, company, rootId: root.value.id };
}

describe("skills routes", () => {
  it("registers a skill, showing the signing secret once and never the sealed one", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const made = await call("POST", "/skills", { user: ana.userId, body: skillBody });
    expect(made.status).toBe(201);
    expect(made.json.data.secret).toMatch(/^whsec_/);
    expect(made.json.data.skill).toMatchObject({
      slug: "crear_servicio",
      url: skillBody.url,
      input_schema: schema,
      timeout_ms: 5_000,
      idempotent: false,
      enabled: true,
      version: 1,
    });
    expect(made.json.data.advice).toEqual([]);

    const list = await call("GET", "/skills", { user: ana.userId });
    expect(list.json.data).toHaveLength(1);
    expect(list.body).not.toContain(made.json.data.secret);
    expect(list.body).not.toMatch(/sealed|secret/i);
    expect(/sealed/i.exec(made.body)).toBeNull();
  });

  it("registers and manages skills with the company's own API key, the same routes as the console", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const leo = await company("Nubex", "leo@nubex.io");
    const key = async (c: { userId: string }) =>
      (await call("POST", "/keys", { user: c.userId, body: { label: "prod" } })).json.data
        .secret as string;
    const anaKey = await key(ana);
    const leoKey = await key(leo);

    const made = await call("POST", "/skills", { token: anaKey, body: skillBody });
    expect(made.status).toBe(201);
    expect(made.json.data.secret).toMatch(/^whsec_/);
    const id = made.json.data.skill.id as string;

    // The console sees what the API created, and the other company's key sees nothing of it.
    expect((await call("GET", "/skills", { user: ana.userId })).json.data).toHaveLength(1);
    expect((await call("GET", "/skills", { token: leoKey })).json.data).toEqual([]);
    expect(
      (await call("PATCH", `/skills/${id}`, { token: leoKey, body: { enabled: false } })).status,
    ).toBe(404);

    const off = await call("PATCH", `/skills/${id}`, { token: anaKey, body: { enabled: false } });
    expect(off.json.data.skill.enabled).toBe(false);
    const rotated = await call("POST", `/skills/${id}/rotate-secret`, { token: anaKey });
    expect(rotated.json.data.secret).toMatch(/^whsec_/);
    expect((await call("DELETE", `/skills/${id}`, { token: anaKey })).status).toBe(200);
    expect((await call("GET", "/skills", { token: anaKey })).json.data).toEqual([]);
  });

  it("a revoked company key stops reaching the skills", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const made = await call("POST", "/keys", { user: ana.userId, body: { label: "prod" } });
    await call("POST", `/keys/${made.json.data.key.id}/revoke`, { user: ana.userId });
    expect((await call("GET", "/skills", { token: made.json.data.secret as string })).status).toBe(
      401,
    );
  });

  it("is for the company only: no platform staff, no other company's ids", async () => {
    const { call, company, rootId } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const leo = await company("Nubex", "leo@nubex.io");
    const made = await call("POST", "/skills", { user: ana.userId, body: skillBody });
    const id = made.json.data.skill.id as string;

    expect((await call("GET", "/skills", { user: rootId })).status).toBeGreaterThanOrEqual(400);
    expect((await call("GET", "/skills")).status).toBe(401);
    for (const [method, url] of [
      ["PATCH", `/skills/${id}`],
      ["DELETE", `/skills/${id}`],
      ["POST", `/skills/${id}/rotate-secret`],
      ["POST", `/skills/${id}/test`],
    ] as const) {
      const r = await call(method, url, { user: leo.userId, body: { arguments: {} } });
      expect([method, r.status]).toEqual([method, 404]);
    }
    expect((await call("GET", "/skills", { user: leo.userId })).json.data).toEqual([]);
  });

  it("answers 422 for a bad body and 404 for an id that is not a uuid", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const user = ana.userId;
    const bad = await call("POST", "/skills", { user, body: { ...skillBody, slug: "Bad Name" } });
    expect([bad.status, bad.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    const wrongType = await call("POST", "/skills", {
      user,
      body: { ...skillBody, idempotent: "yes" },
    });
    expect(wrongType.status).toBe(422);
    const wrongTimeout = await call("POST", "/skills", {
      user,
      body: { ...skillBody, timeout_ms: "fast" },
    });
    expect(wrongTimeout.status).toBe(422);
    expect((await call("PATCH", "/skills/not-a-uuid", { user, body: {} })).status).toBe(404);
  });

  it("edits, switches off, rotates the secret and deletes", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const user = ana.userId;
    const made = await call("POST", "/skills", { user, body: skillBody });
    const id = made.json.data.skill.id as string;

    const off = await call("PATCH", `/skills/${id}`, { user, body: { enabled: false } });
    expect(off.json.data.skill).toMatchObject({ enabled: false, version: 1 });
    const edited = await call("PATCH", `/skills/${id}`, {
      user,
      body: {
        description:
          "Crea un servicio en SOS. Úsala solo con dirección. No la uses para consultar.",
        timeout_ms: 8000,
        idempotent: true,
      },
    });
    expect(edited.json.data.skill).toMatchObject({
      version: 2,
      timeout_ms: 8000,
      idempotent: true,
    });

    const rotated = await call("POST", `/skills/${id}/rotate-secret`, { user });
    expect(rotated.status).toBe(200);
    expect(rotated.json.data.secret).toMatch(/^whsec_/);
    expect(rotated.json.data.secret).not.toBe(made.json.data.secret);
    expect(rotated.body).not.toMatch(/sealed/i);

    expect((await call("DELETE", `/skills/${id}`, { user })).status).toBe(200);
    expect((await call("GET", "/skills", { user })).json.data).toEqual([]);
    expect((await call("DELETE", `/skills/${id}`, { user })).status).toBe(404);
  });

  it("test call: the company's endpoint receives a call it can verify with the secret it was shown", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const user = ana.userId;

    const received: { headers: IncomingMessage["headers"]; body: string }[] = [];
    server = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      req.on("end", () => {
        received.push({ headers: req.headers, body });
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "svc_1", eta_minutes: 15 }));
      });
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;

    const made = await call("POST", "/skills", {
      user,
      body: { ...skillBody, url: `http://127.0.0.1:${port}/hooks/crear` },
    });
    expect(made.status).toBe(201);
    const secret = made.json.data.secret as string;
    const id = made.json.data.skill.id as string;

    const tested = await call("POST", `/skills/${id}/test`, {
      user,
      body: { arguments: { address: "Calle 1 #2-3", notes: null } },
    });
    expect(tested.status).toBe(200);
    expect(tested.json.data).toMatchObject({ ok: true, status: 201 });
    expect(tested.json.data.message).toContain("svc_1");

    expect(received).toHaveLength(1);
    const first = received[0];
    expect(
      verifyWebhook({
        secret,
        headers: {
          "webhook-id": first?.headers["webhook-id"] as string,
          "webhook-timestamp": first?.headers["webhook-timestamp"] as string,
          "webhook-signature": first?.headers["webhook-signature"] as string,
        },
        payload: first?.body ?? "",
        nowSeconds: Math.floor(Date.now() / 1000),
      }),
    ).toBe(true);
    expect(JSON.parse(first?.body ?? "")).toMatchObject({
      skill: "crear_servicio",
      version: 1,
      mode: "test",
      arguments: { address: "Calle 1 #2-3", notes: null },
    });

    // After rotating, the old secret no longer verifies a new call.
    const rotated = await call("POST", `/skills/${id}/rotate-secret`, { user });
    await call("POST", `/skills/${id}/test`, {
      user,
      body: { arguments: { address: "x", notes: null } },
    });
    const second = received[1];
    const verify = (s: string) =>
      verifyWebhook({
        secret: s,
        headers: {
          "webhook-id": second?.headers["webhook-id"] as string,
          "webhook-timestamp": second?.headers["webhook-timestamp"] as string,
          "webhook-signature": second?.headers["webhook-signature"] as string,
        },
        payload: second?.body ?? "",
        nowSeconds: Math.floor(Date.now() / 1000),
      });
    expect(verify(secret)).toBe(false);
    expect(verify(rotated.json.data.secret as string)).toBe(true);
  });

  it("test call: bad arguments are a 422 and no request leaves the platform", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const user = ana.userId;
    const made = await call("POST", "/skills", { user, body: skillBody });
    const id = made.json.data.skill.id as string;
    const bad = await call("POST", `/skills/${id}/test`, {
      user,
      body: { arguments: { address: 5 } },
    });
    expect([bad.status, bad.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    const missing = await call("POST", `/skills/${id}/test`, { user, body: {} });
    expect(missing.status).toBe(422);
  });
});

describe("provider key and model list over the API", () => {
  const keyFor = async (
    call: Awaited<ReturnType<typeof setup>>["call"],
    c: { userId: string },
  ): Promise<string> =>
    (await call("POST", "/keys", { user: c.userId, body: { label: "prod" } })).json.data
      .secret as string;

  it("lists the providers and their models for any authenticated caller, flagging what can answer today", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);
    for (const who of [{ token }, { user: ana.userId }]) {
      const r = await call("GET", "/models", who);
      expect(r.status).toBe(200);
      expect(r.json.data).toEqual(
        expect.arrayContaining([
          {
            provider: "google",
            label: "Google",
            supported: true,
            models: GOOGLE_MODELS.map((id) => ({ id })),
          },
        ]),
      );
      const providers = r.json.data as { provider: string; supported: boolean }[];
      expect(providers.map((p) => p.provider)).toEqual(["anthropic", "google", "openai"]);
      expect(providers.find((p) => p.provider === "openai")?.supported).toBe(false);
    }
    expect((await call("GET", "/models", { token: "mk_live_nope" })).status).toBe(401);
  });

  it("filters the models by provider, and refuses an unknown one", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);
    const one = await call("GET", "/models?provider=google", { token });
    expect(one.status).toBe(200);
    expect(one.json.data).toEqual([
      {
        provider: "google",
        label: "Google",
        supported: true,
        models: GOOGLE_MODELS.map((id) => ({ id })),
      },
    ]);
    const bad = await call("GET", "/models?provider=nope", { token });
    expect([bad.status, bad.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
  });

  it("tests the provider configuration: a key sent in the body before saving it, or the stored one", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);

    const first = await call("POST", "/company/byok/test", { token });
    expect([first.status, first.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);

    const candidate = {
      provider: "google",
      model: "gemini-2.5-flash",
      secret: "AIza-PRIVATE-9f2c",
    };
    const tried = await call("POST", "/company/byok/test", { token, body: candidate });
    expect(tried.status).toBe(200);
    expect(tried.json.data).toEqual({
      ok: true,
      provider: "google",
      model: "gemini-2.5-flash",
      duration_ms: 11,
    });
    expect(tried.body).not.toContain("PRIVATE");
    expect((await call("GET", "/company/byok", { token })).json.data).toBeNull(); // nothing saved

    await call("PUT", "/company/byok", { token, body: candidate });
    const stored = await call("POST", "/company/byok/test", { token });
    expect(stored.json.data).toMatchObject({ ok: true, provider: "google" });
    expect(probed.at(-1)).toEqual({ ...candidate, apiKey: candidate.secret, secret: undefined });
  });

  it("reports a rejected key as data, in the same shape", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);
    const r = await call("POST", "/company/byok/test", {
      token,
      body: { provider: "google", model: "gemini-2.5-flash", secret: "AIza-BAD-key-1" },
    });
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({
      ok: false,
      provider: "google",
      model: "gemini-2.5-flash",
      duration_ms: 3,
      error: {
        code: "LLM_KEY_INVALID",
        message: "The model provider rejected the API key",
        details: {
          provider: "google",
          provider_status: 400,
          provider_message: "API key not valid",
        },
      },
    });
    expect(r.body).not.toContain("BAD-key");
  });

  it("tells which models of a provider the key can really use, trying each one", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);
    const r = await call("POST", "/company/byok/models", {
      token,
      body: { provider: "google", secret: "AIza-PRIVATE-9f2c" },
    });
    expect(r.status).toBe(200);
    expect(r.json.data.provider).toBe("google");
    const all = r.json.data.models as { id: string; available: boolean | null; source: string }[];
    // What only the provider lists comes after the catalog's models, untried.
    expect(all.at(-1)).toEqual({ id: "gemini-3.4-flash", available: null, source: "provider" });
    const models = all.filter((m) => m.source === "catalog");
    expect(models.map((m) => m.id)).toEqual(GOOGLE_MODELS);
    expect(models.every((m) => m.available)).toBe(true);
    expect(probed.map((p) => p.model).sort()).toEqual(models.map((m) => m.id).sort());
    expect(r.body).not.toContain("PRIVATE");
    expect((await call("GET", "/company/byok", { token })).json.data).toBeNull(); // nothing saved

    const bad = await call("POST", "/company/byok/models", {
      token,
      body: { provider: "google", secret: "AIza-BAD-key-1" },
    });
    expect(bad.json.data.models[0]).toMatchObject({
      available: false,
      error: { code: "LLM_KEY_INVALID" },
    });
    const none = await call("POST", "/company/byok/models", { token, body: { provider: "nope" } });
    expect([none.status, none.json.error?.details?.fields]).toEqual([422, ["provider"]]);
    const missing = await call("POST", "/company/byok/models", {
      token,
      body: { provider: "google" },
    });
    expect(missing.status).toBe(422);
  });

  it("answers 422 for a bad candidate and the console can run the test too", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const bad = await call("POST", "/company/byok/test", {
      user: ana.userId,
      body: { provider: "nope", model: "m", secret: "AIza-PRIVATE-9f2c" },
    });
    expect([bad.status, bad.json.error?.details?.fields]).toEqual([422, ["provider"]]);
    const ok = await call("POST", "/company/byok/test", {
      user: ana.userId,
      body: { provider: "google", model: "m", secret: "AIza-PRIVATE-9f2c" },
    });
    expect(ok.json.data.ok).toBe(true);
  });

  it("connects, reads and removes the company's provider key with its API key; the key never comes back", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const token = await keyFor(call, ana);

    expect((await call("GET", "/company/byok", { token })).json.data).toBeNull();
    const saved = await call("PUT", "/company/byok", {
      token,
      body: { provider: "google", model: "gemini-2.5-flash", secret: "AIza-PRIVATE-9f2c" },
    });
    expect(saved.status).toBe(200);
    // Same answer as the console: the company, whose `byok` is the connection summary.
    expect(saved.json.data.byok).toMatchObject({
      provider: "google",
      model: "gemini-2.5-flash",
      last4: "9f2c",
    });
    expect(saved.body).not.toContain("PRIVATE");
    const read = await call("GET", "/company/byok", { token });
    expect(read.json.data).toMatchObject({ provider: "google", last4: "9f2c" });
    expect(read.body).not.toContain("PRIVATE");
    // The console sees the same connection.
    expect((await call("GET", "/company", { user: ana.userId })).json.data.byok).toMatchObject({
      last4: "9f2c",
    });

    expect((await call("DELETE", "/company/byok", { token })).status).toBe(200);
    expect((await call("GET", "/company/byok", { token })).json.data).toBeNull();
  });

  it("answers 422 for a bad provider or key, and isolates companies", async () => {
    const { call, company } = await setup();
    const ana = await company("Acme", "ana@acme.co");
    const leo = await company("Nubex", "leo@nubex.io");
    const anaKey = await keyFor(call, ana);
    const leoKey = await keyFor(call, leo);
    const bad = await call("PUT", "/company/byok", {
      token: anaKey,
      body: { provider: "nope", model: "m", secret: "AIza-PRIVATE-9f2c" },
    });
    expect([bad.status, bad.json.error?.code]).toEqual([422, "VALIDATION_FAILED"]);
    const short = await call("PUT", "/company/byok", {
      token: anaKey,
      body: { provider: "google", model: "gemini-2.5-flash", secret: "x" },
    });
    expect(short.status).toBe(422);
    await call("PUT", "/company/byok", {
      token: anaKey,
      body: { provider: "google", model: "gemini-2.5-flash", secret: "AIza-PRIVATE-9f2c" },
    });
    expect((await call("GET", "/company/byok", { token: leoKey })).json.data).toBeNull();
  });
});
