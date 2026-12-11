import type {
  EgressHttpClient,
  EgressRequest,
  EgressResult,
  SkillInvocation,
  WebhookSigner,
} from "@chatbot/ports";
import { FakeClock } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { HttpSkillInvoker } from "./http-skill-invoker";

class ScriptedEgress implements EgressHttpClient {
  readonly requests: EgressRequest[] = [];
  constructor(private readonly answers: EgressResult[]) {}
  post(request: EgressRequest): Promise<EgressResult> {
    this.requests.push(request);
    const next = this.answers.shift();
    if (next === undefined) throw new Error("no more scripted answers");
    return Promise.resolve(next);
  }
}

const signer: WebhookSigner = {
  sign: ({ id, timestampSeconds, secret }) => ({
    "webhook-id": id,
    "webhook-timestamp": String(timestampSeconds),
    "webhook-signature": `v1,sig-of-${secret}`,
  }),
};

const respond = (status: number, body: string, truncated = false): EgressResult => ({
  kind: "response",
  status,
  body,
  truncated,
});

const invocation = (over: Partial<SkillInvocation> = {}): SkillInvocation => ({
  url: "https://sos.example.com/hooks/crear",
  timeoutMs: 5_000,
  idempotent: false,
  secret: "whsec_abc",
  slug: "crear_servicio",
  version: 3,
  arguments: { address: "Calle 1" },
  mode: "live",
  callId: "call-1",
  messageId: "msg-1",
  runId: "run-1",
  conversationId: "conv-1",
  ...over,
});

function setup(answers: EgressResult[]) {
  const egress = new ScriptedEgress(answers);
  const clock = new FakeClock(1_700_000_000_000);
  const invoker = new HttpSkillInvoker({ egress, signer, clock, sleep: () => Promise.resolve() });
  return { egress, invoker };
}

describe("HttpSkillInvoker: the request", () => {
  it("posts the documented JSON body with Standard Webhooks headers", async () => {
    const { egress, invoker } = setup([respond(200, '{"id":"s1"}')]);
    await invoker.invoke(invocation());
    const sent = egress.requests[0];
    expect(sent?.url).toBe("https://sos.example.com/hooks/crear");
    expect(sent?.timeoutMs).toBe(5_000);
    expect(sent?.maxResponseBytes).toBe(65_536);
    expect(JSON.parse(sent?.body ?? "")).toEqual({
      call_id: "call-1",
      skill: "crear_servicio",
      version: 3,
      arguments: { address: "Calle 1" },
      conversation_id: "conv-1",
      run_id: "run-1",
      mode: "live",
    });
    expect(sent?.headers).toMatchObject({
      "content-type": "application/json",
      "webhook-id": "msg-1",
      "webhook-timestamp": "1700000000",
      "webhook-signature": "v1,sig-of-whsec_abc",
    });
  });

  it("omits the correlation ids when there are none (a console test)", async () => {
    const { egress, invoker } = setup([respond(200, "{}")]);
    await invoker.invoke({
      url: "https://sos.example.com/hooks/crear",
      timeoutMs: 5_000,
      idempotent: false,
      secret: "whsec_abc",
      slug: "crear_servicio",
      version: 1,
      arguments: {},
      mode: "test",
      callId: "test_1",
      messageId: "msg_1",
    });
    const body = JSON.parse(egress.requests[0]?.body ?? "") as Record<string, unknown>;
    expect(body).not.toHaveProperty("run_id");
    expect(body).not.toHaveProperty("conversation_id");
    expect(body["mode"]).toBe("test");
  });

  it("refuses a request body above 64 KiB without calling the endpoint", async () => {
    const { egress, invoker } = setup([]);
    const result = await invoker.invoke(invocation({ arguments: { text: "x".repeat(70_000) } }));
    expect(egress.requests).toHaveLength(0);
    expect(result.outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.http", details: { reason: "request_too_large" } },
    });
  });
});

describe("HttpSkillInvoker: the answer", () => {
  it("returns the parsed JSON of a 2xx answer, with the status and an excerpt", async () => {
    const { invoker } = setup([respond(201, '{"id":"s1","eta":"15 min"}')]);
    const result = await invoker.invoke(invocation());
    expect(result.outcome).toEqual({ ok: true, data: { id: "s1", eta: "15 min" } });
    expect(result.status).toBe(201);
    expect(result.excerpt).toBe('{"id":"s1","eta":"15 min"}');
  });

  it("gives the model the text of a 2xx answer that is not JSON", async () => {
    const { invoker } = setup([respond(200, "Servicio creado")]);
    expect((await invoker.invoke(invocation())).outcome).toEqual({
      ok: true,
      data: "Servicio creado",
    });
  });

  it("treats an empty 2xx answer as null data", async () => {
    const { invoker } = setup([respond(204, "")]);
    expect((await invoker.invoke(invocation())).outcome).toEqual({ ok: true, data: null });
  });

  it("tells the model when the answer was cut", async () => {
    const { invoker } = setup([respond(200, '{"items":[1,2,', true)]);
    expect((await invoker.invoke(invocation())).outcome).toEqual({
      ok: true,
      data: { truncated: true, text: '{"items":[1,2,' },
    });
  });

  it("names a 4xx answer and does not retry it, even when idempotent", async () => {
    const { egress, invoker } = setup([respond(422, '{"error":"address unknown"}')]);
    const result = await invoker.invoke(invocation({ idempotent: true }));
    expect(egress.requests).toHaveLength(1);
    expect(result.outcome).toMatchObject({
      ok: false,
      error: {
        code: "skill.error.http",
        details: { reason: "client_error", status: 422, body: '{"error":"address unknown"}' },
      },
    });
  });

  it("treats a redirect as a failure", async () => {
    const { invoker } = setup([respond(302, "")]);
    expect((await invoker.invoke(invocation())).outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.http", details: { reason: "redirect", status: 302 } },
    });
  });

  it("names a destination refused by the egress policy, never retried", async () => {
    const { egress, invoker } = setup([{ kind: "blocked", reason: "private address" }]);
    const result = await invoker.invoke(invocation({ idempotent: true }));
    expect(egress.requests).toHaveLength(1);
    expect(result.outcome).toMatchObject({ ok: false, error: { code: "skill.error.blocked" } });
  });
});

describe("HttpSkillInvoker: retries", () => {
  it("does not retry a timeout when the skill is not idempotent", async () => {
    const { egress, invoker } = setup([{ kind: "timeout" }]);
    const result = await invoker.invoke(invocation());
    expect(egress.requests).toHaveLength(1);
    expect(result.outcome).toMatchObject({ ok: false, error: { code: "skill.error.timeout" } });
  });

  it("retries once a timeout, a network failure or a 5xx when idempotent, with the same webhook-id", async () => {
    for (const first of [
      { kind: "timeout" } as EgressResult,
      { kind: "network", reason: "connection reset" } as EgressResult,
      respond(503, "busy"),
    ]) {
      const { egress, invoker } = setup([first, respond(200, '{"ok":true}')]);
      const result = await invoker.invoke(invocation({ idempotent: true }));
      expect(result.outcome).toEqual({ ok: true, data: { ok: true } });
      expect(egress.requests).toHaveLength(2);
      expect(egress.requests.map((r) => r.headers["webhook-id"])).toEqual(["msg-1", "msg-1"]);
    }
  });

  it("gives up after one retry", async () => {
    const { egress, invoker } = setup([respond(500, "a"), respond(500, "b")]);
    const result = await invoker.invoke(invocation({ idempotent: true }));
    expect(egress.requests).toHaveLength(2);
    expect(result.outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.http", details: { reason: "server_error", status: 500 } },
    });
  });

  it("names a connection failure without leaking the internal reason into the message", async () => {
    const { invoker } = setup([{ kind: "network", reason: "ECONNREFUSED 10.0.0.5:443" }]);
    const result = await invoker.invoke(invocation());
    expect(result.outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.http", details: { reason: "network" } },
    });
    if (!result.outcome.ok) expect(result.outcome.error.message).not.toContain("10.0.0.5");
  });
});
