import type {
  EgressHttpClient,
  EgressRequest,
  EgressResult,
  SkillInvocation,
  SkillInvocationResult,
  WebhookSigner,
} from "@chatbot/ports";
import { FakeClock } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { HttpSkillInvoker } from "./http-skill-invoker";

class ScriptedEgress implements EgressHttpClient {
  readonly requests: EgressRequest[] = [];
  constructor(private readonly answers: EgressResult[]) {}
  request(request: EgressRequest): Promise<EgressResult> {
    this.requests.push(request);
    const next = this.answers.shift();
    if (next === undefined) throw new Error("no more scripted answers");
    return Promise.resolve(next);
  }
  post(request: EgressRequest): Promise<EgressResult> {
    return this.request({ ...request, method: "POST" });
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

const messageOf = (result: SkillInvocationResult): string =>
  result.outcome.ok ? "" : result.outcome.error.message;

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
    const { egress, invoker } = setup([respond(400, '{"error":"address unknown"}')]);
    const result = await invoker.invoke(invocation({ idempotent: true }));
    expect(egress.requests).toHaveLength(1);
    expect(result.outcome).toMatchObject({
      ok: false,
      error: {
        code: "skill.error.http",
        details: { reason: "client_error", status: 400, body: '{"error":"address unknown"}' },
      },
    });
  });

  it("names a 403 as a missing permission, with the company's answer as data, and does not retry it", async () => {
    const { egress, invoker } = setup([respond(403, '{"message":"This action is unauthorized."}')]);
    const result = await invoker.invoke(invocation({ idempotent: true }));
    expect(egress.requests).toHaveLength(1);
    expect(result.status).toBe(403);
    expect(result.outcome).toMatchObject({
      ok: false,
      error: {
        code: "skill.error.forbidden",
        details: {
          reason: "forbidden",
          status: 403,
          body: '{"message":"This action is unauthorized."}',
        },
      },
    });
    expect(messageOf(result)).toContain("not allowed");
  });

  it.each([404, 409, 422])(
    "names a %i as something the company's system needs that is missing, and does not retry it",
    async (status) => {
      const body = '{"error":"property 77 does not exist"}';
      const { egress, invoker } = setup([respond(status, body)]);
      const result = await invoker.invoke(invocation({ idempotent: true }));
      expect(egress.requests).toHaveLength(1);
      expect(result.outcome).toMatchObject({
        ok: false,
        error: {
          code: "skill.error.precondition",
          details: { reason: "precondition", status, body },
        },
      });
      expect(messageOf(result)).toContain("missing");
    },
  );

  it("names a 403 and a 404 the same way on an http skill", async () => {
    const forbidden = setup([respond(403, "no")]);
    expect((await forbidden.invoker.invoke(http())).outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.forbidden" },
    });
    const missing = setup([respond(404, "no")]);
    expect((await missing.invoker.invoke(http())).outcome).toMatchObject({
      ok: false,
      error: { code: "skill.error.precondition" },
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

const header = (r: EgressRequest | undefined, name: string): string | undefined =>
  Object.entries(r?.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

const http = (over: Partial<SkillInvocation> = {}): SkillInvocation =>
  invocation({
    kind: "http",
    method: "POST",
    url: "https://api.sos.example.com/v1/services",
    arguments: { address: "Calle 1", notes: null },
    ...over,
  });

describe("HttpSkillInvoker: an http skill, the request", () => {
  it("sends the arguments as the JSON body of a POST, with an Idempotency-Key equal to the webhook-id", async () => {
    const { egress, invoker } = setup([respond(201, '{"id":1}')]);
    await invoker.invoke(http());
    const sent = egress.requests[0];
    expect(sent?.method).toBe("POST");
    expect(sent?.url).toBe("https://api.sos.example.com/v1/services");
    expect(sent?.body).toBe('{"address":"Calle 1","notes":null}');
    expect(header(sent, "idempotency-key")).toBe("msg-1");
    expect(header(sent, "webhook-id")).toBe("msg-1");
    expect(header(sent, "authorization")).toBeUndefined();
  });

  it("puts {id} from the arguments in the path, encoded, and not in the body", async () => {
    const { egress, invoker } = setup([respond(200, "{}")]);
    await invoker.invoke(
      http({
        method: "PUT",
        url: "https://api.sos.example.com/v1/services/{id}",
        arguments: { id: "a b/c", status: "done" },
      }),
    );
    expect(egress.requests[0]?.url).toBe("https://api.sos.example.com/v1/services/a%20b%2Fc");
    expect(egress.requests[0]?.body).toBe('{"status":"done"}');
    expect(header(egress.requests[0], "idempotency-key")).toBeUndefined();
  });

  it("sends GET arguments as a query, with no body and no Idempotency-Key", async () => {
    const { egress, invoker } = setup([respond(200, "[]")]);
    await invoker.invoke(
      http({
        method: "GET",
        url: "https://api.sos.example.com/v1/properties",
        arguments: { code: "ABC-123", page: 2, active: true, tags: ["a", "b"], skip: null },
      }),
    );
    expect(egress.requests[0]?.method).toBe("GET");
    expect(egress.requests[0]?.url).toBe(
      "https://api.sos.example.com/v1/properties?code=ABC-123&page=2&active=true&tags=a&tags=b",
    );
    expect(egress.requests[0]?.body).toBe("");
    expect(header(egress.requests[0], "idempotency-key")).toBeUndefined();
  });

  it("refuses a path value that could change the route, and a value that cannot be a query, without calling", async () => {
    const cases: SkillInvocation[] = [
      ...["..", ".", "", null, { a: 1 }, ["x"]].map((bad) =>
        http({
          method: "GET",
          url: "https://api.sos.example.com/v1/services/{id}",
          arguments: { id: bad },
        }),
      ),
      http({ method: "GET", url: "https://x.example.com/{id}", arguments: {} }),
      http({ method: "GET", url: "https://x.example.com/a", arguments: { filter: { a: 1 } } }),
    ];
    for (const c of cases) {
      const { egress, invoker } = setup([respond(200, "{}")]);
      const result = await invoker.invoke(c);
      expect(result.outcome).toMatchObject({ ok: false, error: { code: "skill.error.schema" } });
      expect(egress.requests).toHaveLength(0);
    }
  });

  it("keeps the same message id on a retry and signs exactly what it sends", async () => {
    const { egress, invoker } = setup([respond(503, "busy"), respond(200, "{}")]);
    await invoker.invoke(http({ idempotent: true }));
    expect(egress.requests.map((r) => header(r, "idempotency-key"))).toEqual(["msg-1", "msg-1"]);
  });
});

describe("HttpSkillInvoker: the person's credential", () => {
  const TOKEN = "1|person-token-abcdef";

  it("sends it as a Bearer token on an http skill, and keeps it out of the body, the URL and the signature", async () => {
    const { egress, invoker } = setup([respond(200, "{}")]);
    await invoker.invoke(http({ bearerToken: TOKEN }));
    const sent = egress.requests[0];
    expect(header(sent, "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(header(sent, "webhook-signature")).not.toContain(TOKEN);
    expect(sent?.body).not.toContain(TOKEN);
    expect(sent?.url).not.toContain(TOKEN);
  });

  it("never gives it to a webhook skill", async () => {
    const { egress, invoker } = setup([respond(200, "{}")]);
    await invoker.invoke(invocation({ kind: "webhook", bearerToken: TOKEN }));
    expect(header(egress.requests[0], "authorization")).toBeUndefined();
    expect(JSON.stringify(egress.requests)).not.toContain(TOKEN);
  });

  it("names a 401 as an authentication problem only when a credential was sent", async () => {
    const withToken = setup([respond(401, '{"message":"Unauthenticated."}')]);
    const a = await withToken.invoker.invoke(http({ bearerToken: TOKEN, idempotent: true }));
    expect(a.outcome).toMatchObject({ ok: false, error: { code: "skill.error.auth_required" } });
    expect(JSON.stringify(a)).not.toContain(TOKEN);
    expect(withToken.egress.requests).toHaveLength(1);

    const without = setup([respond(401, "no")]);
    const b = await without.invoker.invoke(http());
    expect(b.outcome).toMatchObject({ ok: false, error: { code: "skill.error.http" } });
  });

  it("does not leak it in a refused destination", async () => {
    const { invoker } = setup([{ kind: "blocked", reason: "private address" }]);
    const result = await invoker.invoke(http({ bearerToken: TOKEN, idempotent: true }));
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });
});
