import { asInstant } from "@chatbot/domain";
import type {
  Clock,
  EgressHttpClient,
  EgressRequest,
  EgressResult,
  SkillInvocation,
  WebhookSigner,
} from "@chatbot/ports";
import { describe, expect, it } from "vitest";

import { EgressSkillInvoker } from "./egress-skill-invoker";

const SECRET = "whsec_top-secret-value";

/** A signer that shows what was signed: the signature is the secret length plus the payload. */
const signer: WebhookSigner = {
  sign: ({ id, timestampSeconds, payload, secret }) => ({
    "webhook-id": id,
    "webhook-timestamp": String(timestampSeconds),
    "webhook-signature": `v1,len${String(secret.length)}:${payload}`,
  }),
};

function setup(...answers: EgressResult[]) {
  const sent: EgressRequest[] = [];
  let time = 1_000_000;
  const clock: Clock = { now: () => asInstant((time += 10)) };
  const queue = [...answers];
  const egress: EgressHttpClient = {
    request: (r) => {
      sent.push(r);
      return Promise.resolve(queue.shift() ?? { kind: "timeout" });
    },
    post: (r) => egress.request({ ...r, method: "POST" }),
  };
  return { invoker: new EgressSkillInvoker({ egress, signer, clock }), sent };
}

const json = (status: number, body: unknown, truncated = false): EgressResult => ({
  kind: "response",
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  truncated,
});

const call = (over: Partial<SkillInvocation> = {}): SkillInvocation => ({
  url: "https://api.sos.example.com/v1/services",
  kind: "http",
  method: "POST",
  timeoutMs: 5_000,
  idempotent: false,
  secret: SECRET,
  slug: "create_service",
  version: 3,
  arguments: { address: "Calle 1", notes: null },
  mode: "live",
  callId: "call_1",
  messageId: "msg_1",
  ...over,
});

const header = (r: EgressRequest | undefined, name: string): string | undefined =>
  Object.entries(r?.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];

describe("EgressSkillInvoker: webhook skills", () => {
  it("posts the signed envelope and returns the company's JSON answer", async () => {
    const { invoker, sent } = setup(json(200, { service_id: 9 }));
    const result = await invoker.invoke(
      call({ kind: "webhook", runId: "run_1", conversationId: "conv_1" }),
    );
    expect(result.outcome).toEqual({ ok: true, data: { service_id: 9 } });
    expect(result.status).toBe(200);
    const request = sent[0];
    expect(request?.method).toBe("POST");
    const body = JSON.parse(request?.body ?? "") as Record<string, unknown>;
    expect(body).toEqual({
      call_id: "call_1",
      skill: "create_service",
      version: 3,
      arguments: { address: "Calle 1", notes: null },
      mode: "live",
      run_id: "run_1",
      conversation_id: "conv_1",
    });
    expect(header(request, "webhook-id")).toBe("msg_1");
    // The signature covers exactly the body that was sent.
    expect(header(request, "webhook-signature")).toBe(
      `v1,len${String(SECRET.length)}:${request?.body ?? ""}`,
    );
    expect(header(request, "content-type")).toBe("application/json");
  });
});

describe("EgressSkillInvoker: http skills, request shape", () => {
  it("sends the arguments as they are, as the JSON body of a POST, with an Idempotency-Key", async () => {
    const { invoker, sent } = setup(json(201, { id: 1 }));
    await invoker.invoke(call());
    expect(sent[0]?.method).toBe("POST");
    expect(sent[0]?.url).toBe("https://api.sos.example.com/v1/services");
    expect(sent[0]?.body).toBe('{"address":"Calle 1","notes":null}');
    expect(header(sent[0], "idempotency-key")).toBe("msg_1");
    expect(header(sent[0], "webhook-id")).toBe("msg_1");
    expect(header(sent[0], "authorization")).toBeUndefined();
  });

  it("puts {id} from the arguments in the path, encoded, and not in the body", async () => {
    const { invoker, sent } = setup(json(200, {}));
    await invoker.invoke(
      call({
        method: "PUT",
        url: "https://api.sos.example.com/v1/services/{id}",
        arguments: { id: "a b/c", status: "done" },
      }),
    );
    expect(sent[0]?.url).toBe("https://api.sos.example.com/v1/services/a%20b%2Fc");
    expect(sent[0]?.body).toBe('{"status":"done"}');
    expect(header(sent[0], "idempotency-key")).toBeUndefined();
  });

  it("sends GET arguments as a query, with no body and no Idempotency-Key", async () => {
    const { invoker, sent } = setup(json(200, []));
    await invoker.invoke(
      call({
        method: "GET",
        url: "https://api.sos.example.com/v1/properties",
        arguments: { code: "ABC-123", page: 2, active: true, tags: ["a", "b"], skip: null },
      }),
    );
    expect(sent[0]?.method).toBe("GET");
    expect(sent[0]?.url).toBe(
      "https://api.sos.example.com/v1/properties?code=ABC-123&page=2&active=true&tags=a&tags=b",
    );
    expect(sent[0]?.body).toBe("");
    expect(header(sent[0], "idempotency-key")).toBeUndefined();
  });

  it("refuses a path value that could change the route, without calling", async () => {
    for (const bad of ["..", ".", "", null, { a: 1 }, ["x"]]) {
      const { invoker, sent } = setup(json(200, {}));
      const result = await invoker.invoke(
        call({
          method: "GET",
          url: "https://api.sos.example.com/v1/services/{id}",
          arguments: { id: bad },
        }),
      );
      expect(result.outcome.ok).toBe(false);
      if (!result.outcome.ok) expect(result.outcome.error.code).toBe("skill.error.schema");
      expect(sent).toHaveLength(0);
    }
  });

  it("refuses a missing path value and a nested query value, without calling", async () => {
    const { invoker, sent } = setup(json(200, {}));
    const missing = await invoker.invoke(
      call({ method: "GET", url: "https://x.example.com/{id}", arguments: {} }),
    );
    const nested = await invoker.invoke(
      call({ method: "GET", url: "https://x.example.com/a", arguments: { filter: { a: 1 } } }),
    );
    for (const r of [missing, nested]) {
      expect(r.outcome.ok).toBe(false);
      if (!r.outcome.ok) expect(r.outcome.error.code).toBe("skill.error.schema");
    }
    expect(sent).toHaveLength(0);
  });

  it("signs the body that was sent and keeps the same message id", async () => {
    const { invoker, sent } = setup(json(200, {}));
    await invoker.invoke(call());
    expect(header(sent[0], "webhook-signature")).toBe(
      `v1,len${String(SECRET.length)}:${sent[0]?.body ?? ""}`,
    );
  });
});

describe("EgressSkillInvoker: what the model is told", () => {
  it("turns an empty answer into null and plain text into a string", async () => {
    const empty = await setup(json(204, "")).invoker.invoke(call());
    const text = await setup(json(200, "created")).invoker.invoke(call());
    expect(empty.outcome).toEqual({ ok: true, data: null });
    expect(text.outcome).toEqual({ ok: true, data: "created" });
  });

  it("tells the model when the answer was cut", async () => {
    const result = await setup(json(200, '{"a":', true)).invoker.invoke(call());
    expect(result.outcome).toEqual({ ok: true, data: { truncated: true, content: '{"a":' } });
  });

  it("returns a 4xx as a named error with the API's own message, and never retries it", async () => {
    const { invoker, sent } = setup(json(422, { message: "The address is required" }));
    const result = await invoker.invoke(call({ idempotent: true }));
    expect(result.outcome.ok).toBe(false);
    if (!result.outcome.ok) {
      expect(result.outcome.error.code).toBe("skill.error.http");
      expect(result.outcome.error.message).toContain("422");
      expect(result.outcome.error.message).toContain("The address is required");
    }
    expect(sent).toHaveLength(1);
  });

  it("treats a redirect as a failure", async () => {
    const result = await setup(json(302, "")).invoker.invoke(call());
    expect(result.outcome.ok).toBe(false);
  });

  it("retries a 5xx or a timeout once, only when the skill is idempotent, with the same message id", async () => {
    const retried = setup(json(503, "down"), json(200, { ok: true }));
    const result = await retried.invoker.invoke(call({ idempotent: true }));
    expect(result.outcome).toEqual({ ok: true, data: { ok: true } });
    expect(retried.sent).toHaveLength(2);
    expect(header(retried.sent[1], "webhook-id")).toBe("msg_1");
    expect(header(retried.sent[1], "idempotency-key")).toBe("msg_1");

    const once = setup(json(503, "down"), json(200, {}));
    expect((await once.invoker.invoke(call())).outcome.ok).toBe(false);
    expect(once.sent).toHaveLength(1);

    const timeouts = setup({ kind: "timeout" }, { kind: "timeout" }, json(200, {}));
    const slow = await timeouts.invoker.invoke(call({ idempotent: true }));
    expect(timeouts.sent).toHaveLength(2);
    if (!slow.outcome.ok) expect(slow.outcome.error.code).toBe("skill.error.timeout");
  });

  it("names a refused destination and a dropped connection, without retrying the first", async () => {
    const blocked = setup({ kind: "blocked", reason: "The destination is not allowed" });
    const b = await blocked.invoker.invoke(call({ idempotent: true }));
    if (!b.outcome.ok) expect(b.outcome.error.code).toBe("skill.error.blocked");
    expect(blocked.sent).toHaveLength(1);

    const n = await setup({ kind: "network", reason: "Could not connect" }).invoker.invoke(call());
    if (!n.outcome.ok) expect(n.outcome.error.code).toBe("skill.error.http");
  });

  it("never lets the secret reach the request, the answer or an error", async () => {
    const { invoker, sent } = setup(json(500, "boom"));
    const result = await invoker.invoke(call());
    const everything = JSON.stringify({ sent, result }).replace(/len\d+/g, "");
    expect(everything).not.toContain(SECRET);
  });

  it("reports the status, the duration and the start of the answer for the console", async () => {
    const result = await setup(json(200, { hello: "world" })).invoker.invoke(call());
    expect(result.status).toBe(200);
    expect(result.durationMs).toBeGreaterThan(0);
    expect(result.excerpt).toContain("hello");
  });
});

describe("EgressSkillInvoker: the person's credential", () => {
  const TOKEN = "1|person-token-abcdef";

  it("sends it as a Bearer token on an http skill, and keeps it out of the signature", async () => {
    const { invoker, sent } = setup(json(200, {}));
    await invoker.invoke(call({ bearerToken: TOKEN }));
    expect(header(sent[0], "authorization")).toBe(`Bearer ${TOKEN}`);
    expect(header(sent[0], "webhook-signature")).not.toContain(TOKEN);
    expect(sent[0]?.body).not.toContain(TOKEN);
    expect(sent[0]?.url).not.toContain(TOKEN);
  });

  it("sends no Authorization header when there is no credential", async () => {
    const { invoker, sent } = setup(json(200, {}));
    await invoker.invoke(call());
    expect(header(sent[0], "authorization")).toBeUndefined();
  });

  it("never gives it to a webhook skill", async () => {
    const { invoker, sent } = setup(json(200, {}));
    await invoker.invoke(call({ kind: "webhook", bearerToken: TOKEN }));
    expect(header(sent[0], "authorization")).toBeUndefined();
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
  });

  it("names a 401 as an authentication problem, so the assistant can ask the person to sign in again", async () => {
    const { invoker, sent } = setup(json(401, { message: "Unauthenticated." }));
    const result = await invoker.invoke(call({ bearerToken: TOKEN, idempotent: true }));
    expect(result.outcome.ok).toBe(false);
    if (!result.outcome.ok) expect(result.outcome.error.code).toBe("skill.error.auth_required");
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(sent).toHaveLength(1);
  });

  it("keeps a 401 without a credential as a plain http error", async () => {
    const result = await setup(json(401, "no")).invoker.invoke(call());
    if (!result.outcome.ok) expect(result.outcome.error.code).toBe("skill.error.http");
  });

  it("does not retry or leak it when the destination is refused", async () => {
    const { invoker, sent } = setup({ kind: "blocked", reason: "The destination is not allowed" });
    const result = await invoker.invoke(call({ bearerToken: TOKEN, idempotent: true }));
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(sent).toHaveLength(1);
  });
});
