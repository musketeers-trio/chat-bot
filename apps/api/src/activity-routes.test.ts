/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any -- res.json() is untyped by design; these tests read response bodies directly */
import {
  approveCompany,
  createActivityRecorder,
  createKey,
  createSuperUser,
  registerCompany,
  type Actor,
  type ConsoleDeps,
} from "@chatbot/application";
import {
  asBotVersionId,
  asClientEventId,
  asConversationId,
  asInstant,
  asTenantId,
  type ClientEvent,
} from "@chatbot/domain";
import {
  FakeClock,
  InMemoryClientEventLog,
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

let open: FastifyInstance | undefined;
afterEach(async () => {
  await open?.close();
  open = undefined;
});

async function setup() {
  let n = 0;
  const ids = { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` };
  let recorded = 0;
  const clock = new FakeClock();
  const store = new InMemoryConsoleStore();
  const persistence = new InMemoryPersistence();
  const activityLog = new InMemoryClientEventLog();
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
    clock,
    ids,
    activityLog,
    persistence,
  };
  const app = buildApp({
    persistence,
    queue: new InMemoryRunQueue(),
    events: new InMemoryEventBus(),
    clock,
    ids,
    logger: new RecordingLogger(),
    activity: createActivityRecorder({
      log: activityLog,
      persistence,
      clock,
      ids: { next: () => uuidFor(`recorded-${String((recorded += 1))}`) },
    }),
    config: {
      apiKey: API_KEY,
      tenantId: MVP_TENANT,
      botVersionId: asBotVersionId(uuidFor("mvp-bot")),
      corsOrigins: [],
      sseHeartbeatMs: 10_000,
    },
    console: consoleDeps,
  });
  open = app;

  const call = async (
    bearer: string | undefined,
    method: "GET" | "POST",
    url: string,
    opts: { body?: unknown; user?: string } = {},
  ) => {
    const res = await app.inject({
      method,
      url: `/api/v1${url}`,
      headers: {
        ...(bearer === undefined ? {} : { authorization: `Bearer ${bearer}` }),
        ...(opts.user === undefined ? {} : { "x-user-id": opts.user }),
      },
      ...(opts.body === undefined ? {} : { payload: opts.body as never }),
    });
    return {
      status: res.statusCode,
      json: res.json() as {
        data?: any;
        meta?: any;
        error?: { code: string; message: string };
      },
    };
  };

  const root = await createSuperUser(consoleDeps, {
    email: "root@musk.ai",
    password: "password-root",
  });
  if (!root.ok) throw new Error("setup failed");
  const rootActor: Actor = { userId: root.value.id, role: "super" };

  /** An approved company with one console user and one API key. */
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

  let seq = 0;
  const record = (tenant: string, over: Partial<ClientEvent> = {}): Promise<void> => {
    seq += 1;
    return activityLog.append({
      id: asClientEventId(uuidFor(`event-${String(seq)}`)),
      key: `key-${String(seq)}`,
      tenantId: asTenantId(tenant),
      at: asInstant(1_700_000_000_000 + seq * 1_000),
      kind: "message.received",
      severity: "info",
      ...over,
    });
  };
  return { call, company, record, rootId: root.value.id, persistence, activityLog };
}

const tenantsOf = (res: { json: { data?: any } }): string[] =>
  (res.json.data as { tenant_id: string }[]).map((e) => e.tenant_id).sort();

describe("activity log: who sees what", () => {
  it("lets the platform team see every company, and narrow to one", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const b = await w.company("Beta", "bea@beta.co");
    await w.record(a.companyId);
    await w.record(a.companyId);
    await w.record(b.companyId);
    await w.record(MVP_TENANT);

    const all = await w.call(API_KEY, "GET", "/activity", { user: w.rootId });
    const onlyB = await w.call(API_KEY, "GET", `/activity?company_id=${b.companyId}`, {
      user: w.rootId,
    });

    expect(all.status).toBe(200);
    expect(all.json.meta.pagination).toMatchObject({ total: 4 });
    expect(tenantsOf(all)).toEqual([a.companyId, a.companyId, b.companyId, MVP_TENANT].sort());
    expect(tenantsOf(onlyB)).toEqual([b.companyId]);
  });

  it("shows a company user only their own company, and answers 404 for another one", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const b = await w.company("Beta", "bea@beta.co");
    await w.record(a.companyId);
    await w.record(b.companyId);

    const own = await w.call(API_KEY, "GET", "/activity", { user: a.userId });
    const other = await w.call(API_KEY, "GET", `/activity?company_id=${b.companyId}`, {
      user: a.userId,
    });
    const itself = await w.call(API_KEY, "GET", `/activity?company_id=${a.companyId}`, {
      user: a.userId,
    });

    expect(tenantsOf(own)).toEqual([a.companyId]);
    expect(tenantsOf(itself)).toEqual([a.companyId]);
    expect([other.status, other.json.error?.code]).toEqual([404, "RESOURCE_NOT_FOUND"]);
  });

  it("answers 401 without credentials, and to the console's key without a signed-in user", async () => {
    const w = await setup();
    expect((await w.call(undefined, "GET", "/activity")).status).toBe(401);
    expect((await w.call(API_KEY, "GET", "/activity")).status).toBe(401);
  });
});

describe("activity log: a company's backend shows its client their own events", () => {
  it("filters by the person's id, with the text they wrote, and never leaks another company", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const b = await w.company("Beta", "bea@beta.co");
    const talk = async (secret: string, person: string, text: string) => {
      const conversation = await w.call(secret, "POST", "/conversations", {
        body: { end_user: { id: person } },
      });
      const id = conversation.json.data.id as string;
      await w.call(secret, "POST", `/conversations/${id}/messages`, { body: { text } });
      return id;
    };
    await talk(a.secret, "45", "mi nevera no enfría");
    await talk(a.secret, "46", "quiero cancelar");
    await talk(b.secret, "45", "secreto de la otra empresa");

    const ana = await w.call(a.secret, "GET", "/activity?end_user_id=45");
    const luis = await w.call(a.secret, "GET", "/activity?end_user_id=46");

    expect(ana.status).toBe(200);
    expect(ana.json.data).toHaveLength(1);
    expect(ana.json.data[0]).toMatchObject({
      kind: "message.received",
      severity: "info",
      tenant_id: a.companyId,
      end_user_id: "45",
      text: "mi nevera no enfría",
    });
    expect((luis.json.data as { text: string }[]).map((e) => e.text)).toEqual(["quiero cancelar"]);
    expect(JSON.stringify([ana.json, luis.json])).not.toContain("otra empresa");
  });

  it("answers 404 when the key asks for another company, and 401 for a wrong key", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const b = await w.company("Beta", "bea@beta.co");

    const other = await w.call(a.secret, "GET", `/activity?company_id=${b.companyId}`);

    expect(other.status).toBe(404);
    expect((await w.call(`mk_live_${"x".repeat(32)}`, "GET", "/activity")).status).toBe(401);
  });
});

describe("activity log: the text of a message", () => {
  it("is read from the conversation, and is gone when the conversation is deleted", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const conversation = await w.call(a.secret, "POST", "/conversations", {
      body: { end_user: { id: "45" } },
    });
    const id = conversation.json.data.id as string;
    await w.call(a.secret, "POST", `/conversations/${id}/messages`, { body: { text: "hola" } });

    expect((await w.call(a.secret, "GET", "/activity")).json.data[0].text).toBe("hola");

    await w.persistence.withTenant(asTenantId(a.companyId), (r) =>
      r.conversations.delete(asConversationId(id)),
    );
    const after = await w.call(a.secret, "GET", "/activity");
    expect(after.json.data).toHaveLength(1);
    expect(after.json.data[0]).toMatchObject({ kind: "message.received", text: null });
  });

  it("hides key patterns and shortens a long message", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const conversation = await w.call(a.secret, "POST", "/conversations");
    const id = conversation.json.data.id as string;
    const long = `mi clave es sk-abcdefgh12345678 ${"x".repeat(300)}`;
    await w.call(a.secret, "POST", `/conversations/${id}/messages`, { body: { text: long } });

    const text = (await w.call(a.secret, "GET", "/activity")).json.data[0].text as string;

    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("sk-abcdefgh");
    expect(text.length).toBeLessThanOrEqual(201);
    expect(text.endsWith("…")).toBe(true);
  });

  it("never carries the item reference or the dedupe key, and keeps absent fields as null", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    await w.record(a.companyId, { kind: "run.failed", severity: "error", code: "LLM_KEY_INVALID" });

    const [event] = (await w.call(a.secret, "GET", "/activity")).json.data as Record<
      string,
      unknown
    >[];

    expect(event).toEqual({
      id: expect.any(String) as string,
      at: new Date(1_700_000_001_000).toISOString(),
      kind: "run.failed",
      severity: "error",
      tenant_id: a.companyId,
      conversation_id: null,
      run_id: null,
      end_user_id: null,
      code: "LLM_KEY_INVALID",
      detail: null,
      text: null,
    });
  });
});

describe("activity log: filters and pages", () => {
  it("filters by kind and severity, each taking several values, newest first", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    await w.record(a.companyId, { kind: "message.received" });
    await w.record(a.companyId, { kind: "run.failed", severity: "error" });
    await w.record(a.companyId, { kind: "stream.disconnected", severity: "warn" });
    await w.record(a.companyId, { kind: "skill.failed", severity: "warn" });

    const kinds = await w.call(a.secret, "GET", "/activity?kind=run.failed,stream.disconnected");
    const problems = await w.call(a.secret, "GET", "/activity?severity=warn,error");

    expect((kinds.json.data as { kind: string }[]).map((e) => e.kind)).toEqual([
      "stream.disconnected",
      "run.failed",
    ]);
    expect(problems.json.data).toHaveLength(3);
  });

  it("pages the result with our own pagination names", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    for (let i = 0; i < 5; i += 1) await w.record(a.companyId);

    const second = await w.call(a.secret, "GET", "/activity?per_page=2&page=2");
    const defaults = await w.call(a.secret, "GET", "/activity");

    expect(second.json.data).toHaveLength(2);
    expect(second.json.meta.pagination).toEqual({
      page: 2,
      per_page: 2,
      total: 5,
      total_pages: 3,
      has_more: true,
    });
    expect(defaults.json.meta.pagination).toMatchObject({ page: 1, per_page: 20, has_more: false });
    expect(typeof second.json.meta.request_id).toBe("string");
  });

  it("answers 422 naming the field for a value it cannot use", async () => {
    const w = await setup();
    const a = await w.company("Acme", "ana@acme.co");
    const cases: [string, string][] = [
      ["kind=bogus", "kind"],
      ["kind=run.failed,bogus", "kind"],
      ["severity=fatal", "severity"],
      ["page=0", "page"],
      ["page=abc", "page"],
      ["per_page=101", "per_page"],
      ["per_page=0", "per_page"],
      ["conversation_id=nope", "conversation_id"],
      [`end_user_id=${"x".repeat(129)}`, "end_user_id"],
    ];
    for (const [query, field] of cases) {
      const r = await w.call(a.secret, "GET", `/activity?${query}`);
      expect([query, r.status, r.json.error?.code]).toEqual([query, 422, "VALIDATION_FAILED"]);
      expect(r.json.error?.message).toContain(field);
    }
    const asRoot = await w.call(API_KEY, "GET", "/activity?company_id=nope", { user: w.rootId });
    expect([asRoot.status, asRoot.json.error?.message]).toEqual([
      422,
      expect.stringContaining("company_id"),
    ]);
  });
});
