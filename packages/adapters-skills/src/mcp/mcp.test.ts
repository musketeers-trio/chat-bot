/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-explicit-any -- these tests read the JSON bodies the client sent */
import type {
  EgressHttpClient,
  EgressRequest,
  EgressResult,
  SkillInvocation,
  SkillInvoker,
} from "@chatbot/ports";
import { FakeClock } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { McpHttpClient } from "./mcp-http-client";
import { McpSkillInvoker } from "./mcp-skill-invoker";
import { RoutingSkillInvoker } from "./routing-skill-invoker";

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

const respond = (
  status: number,
  body: unknown,
  headers?: Record<string, string>,
): EgressResult => ({
  kind: "response",
  status,
  body: typeof body === "string" ? body : JSON.stringify(body),
  truncated: false,
  ...(headers === undefined ? {} : { headers }),
});

const rpcResult = (id: number, result: unknown) => respond(200, { jsonrpc: "2.0", id, result });

const URL = "https://mcp.sos.example.com/mcp";
const tool = (name: string) => ({
  name,
  description: `Tool ${name}.`,
  inputSchema: { type: "object", properties: { q: { type: "string" } }, required: ["q"] },
});

const bodyOf = (r: EgressRequest | undefined) => JSON.parse(r?.body ?? "{}") as Record<string, any>;

function client(answers: EgressResult[]) {
  const egress = new ScriptedEgress(answers);
  return { egress, mcp: new McpHttpClient({ egress, sleep: () => Promise.resolve() }) };
}

describe("McpHttpClient.listTools: protocol 2026-07-28", () => {
  it("sends the stateless headers and _meta, and reads every page", async () => {
    const { egress, mcp } = client([
      rpcResult(1, { tools: [tool("a")], nextCursor: "p2" }),
      rpcResult(2, { tools: [tool("b")] }),
    ]);
    const found = await mcp.listTools({ url: URL, bearerToken: "tok", timeoutMs: 5_000 });
    expect(found).toEqual({
      ok: true,
      protocolVersion: "2026-07-28",
      tools: [
        { name: "a", description: "Tool a.", inputSchema: tool("a").inputSchema },
        { name: "b", description: "Tool b.", inputSchema: tool("b").inputSchema },
      ],
    });
    const first = egress.requests[0];
    expect(first?.method).toBe("POST");
    expect(first?.url).toBe(URL);
    expect(first?.headers).toMatchObject({
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      authorization: "Bearer tok",
    });
    expect(first?.headers["mcp-session-id"]).toBeUndefined();
    const body = bodyOf(first);
    expect(body).toMatchObject({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(body["params"]._meta).toMatchObject({
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    });
    expect(body["params"]._meta["io.modelcontextprotocol/clientInfo"].name).toEqual(
      expect.any(String),
    );
    expect(bodyOf(egress.requests[1])["params"].cursor).toBe("p2");
  });

  it("reads an answer sent as a Server-Sent Events stream", async () => {
    const sse = [
      ": keep-alive",
      "",
      'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{}}',
      "",
      `data: ${JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [tool("a")] } })}`,
      "",
    ].join("\n");
    const { mcp } = client([respond(200, sse)]);
    const found = await mcp.listTools({ url: URL, timeoutMs: 5_000 });
    expect(found.ok && found.tools.map((t) => t.name)).toEqual(["a"]);
  });

  it("names a refused token, a blocked address and a broken answer without internal detail", async () => {
    const cases: [EgressResult, RegExp][] = [
      [respond(401, ""), /token/i],
      [{ kind: "blocked", reason: "The destination is not allowed" }, /not allowed/i],
      [{ kind: "timeout" }, /did not answer/i],
      [respond(200, "not json"), /not a valid MCP answer/i],
      [respond(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "nope" } }), /nope/],
    ];
    for (const [answer, reason] of cases) {
      const { mcp } = client([answer]);
      const found = await mcp.listTools({ url: URL, timeoutMs: 5_000 });
      expect(found.ok).toBe(false);
      expect(!found.ok && found.reason).toMatch(reason);
    }
  });
});

describe("McpHttpClient.listTools: 2025-11-25 servers", () => {
  it("falls back to initialize and a session when the server does not speak the new revision", async () => {
    const { egress, mcp } = client([
      respond(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: "Bad Request: Server not initialized" },
      }),
      respond(
        200,
        { jsonrpc: "2.0", id: 2, result: { protocolVersion: "2025-06-18", capabilities: {} } },
        { "mcp-session-id": "sess-1" },
      ),
      respond(202, ""),
      rpcResult(3, { tools: [tool("a")] }),
    ]);
    const found = await mcp.listTools({ url: URL, bearerToken: "tok", timeoutMs: 5_000 });
    expect(found).toMatchObject({ ok: true, protocolVersion: "2025-06-18" });

    const [, init, initialized, list] = egress.requests;
    expect(bodyOf(init)).toMatchObject({
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {} },
    });
    expect(init?.responseHeaders).toContain("mcp-session-id");
    expect(bodyOf(initialized)).toEqual({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(initialized?.headers).toMatchObject({
      "mcp-session-id": "sess-1",
      "mcp-protocol-version": "2025-06-18",
    });
    expect(list?.headers).toMatchObject({
      "mcp-session-id": "sess-1",
      "mcp-protocol-version": "2025-06-18",
      authorization: "Bearer tok",
    });
    expect(list?.headers["mcp-method"]).toBeUndefined();
    expect(bodyOf(list)["params"]?._meta).toBeUndefined();
  });

  it("uses the version the server says it supports when it refuses ours", async () => {
    const { egress, mcp } = client([
      respond(400, {
        jsonrpc: "2.0",
        id: 1,
        error: {
          code: -32022,
          message: "Unsupported protocol version",
          data: { supported: ["2025-11-25"], requested: "2026-07-28" },
        },
      }),
      rpcResult(2, { protocolVersion: "2025-11-25", capabilities: {} }),
      respond(202, ""),
      rpcResult(3, { tools: [] }),
    ]);
    const found = await mcp.listTools({ url: URL, timeoutMs: 5_000 });
    expect(found).toEqual({ ok: true, protocolVersion: "2025-11-25", tools: [] });
    expect(bodyOf(egress.requests[1])["params"].protocolVersion).toBe("2025-11-25");
  });
});

const invocation = (over: Partial<SkillInvocation> = {}): SkillInvocation => ({
  url: URL,
  kind: "mcp",
  timeoutMs: 5_000,
  idempotent: false,
  secret: "",
  bearerToken: "tok",
  slug: "crm__get_customer",
  version: 1,
  arguments: { email: "ana@x.co", notes: null },
  mode: "live",
  callId: "call-1",
  messageId: "run-1:0:call-1",
  runId: "run-1",
  conversationId: "conv-1",
  mcp: { tool: "get-customer", protocolVersion: "2026-07-28" },
  ...over,
});

function invoker(answers: EgressResult[]) {
  const egress = new ScriptedEgress(answers);
  const mcp = new McpHttpClient({ egress, sleep: () => Promise.resolve() });
  return {
    egress,
    invoker: new McpSkillInvoker({
      client: mcp,
      clock: new FakeClock(1_000),
      sleep: () => Promise.resolve(),
    }),
  };
}

describe("McpSkillInvoker", () => {
  it("calls the tool by its own name, drops null arguments and passes the call's ids in _meta", async () => {
    const { egress, invoker: inv } = invoker([
      rpcResult(1, {
        content: [{ type: "text", text: '{"name":"Ana"}' }],
        structuredContent: { name: "Ana" },
      }),
    ]);
    const result = await inv.invoke(invocation());
    expect(result.outcome).toEqual({ ok: true, data: { name: "Ana" } });
    const sent = egress.requests[0];
    expect(sent?.headers).toMatchObject({
      "mcp-method": "tools/call",
      "mcp-name": "get-customer",
      authorization: "Bearer tok",
    });
    const params = bodyOf(sent)["params"];
    expect(params.name).toBe("get-customer");
    expect(params.arguments).toEqual({ email: "ana@x.co" });
    expect(params._meta).toMatchObject({
      "chatbot.platform/call_id": "call-1",
      "chatbot.platform/idempotency_key": "run-1:0:call-1",
      "chatbot.platform/run_id": "run-1",
      "chatbot.platform/conversation_id": "conv-1",
      "chatbot.platform/mode": "live",
    });
  });

  it("passes the person the company named for the conversation, and nothing when it named none", async () => {
    const reply = () => rpcResult(1, { content: [], structuredContent: {} });
    const { egress, invoker: inv } = invoker([reply(), reply()]);
    await inv.invoke(invocation({ endUserId: "123" }));
    await inv.invoke(invocation());
    expect(bodyOf(egress.requests[0])["params"]._meta).toMatchObject({
      "chatbot.platform/end_user_id": "123",
    });
    expect(bodyOf(egress.requests[1])["params"]._meta).not.toHaveProperty(
      "chatbot.platform/end_user_id",
    );
  });

  it("hands text content to the model when there is no structured content", async () => {
    const { invoker: inv } = invoker([
      rpcResult(1, {
        content: [
          { type: "text", text: "line 1" },
          { type: "text", text: "line 2" },
        ],
      }),
    ]);
    expect((await inv.invoke(invocation())).outcome).toEqual({ ok: true, data: "line 1\nline 2" });
  });

  it("turns isError into a tool error the model reads", async () => {
    const { invoker: inv } = invoker([
      rpcResult(1, { content: [{ type: "text", text: "Customer not found" }], isError: true }),
    ]);
    const { outcome } = await inv.invoke(invocation());
    expect(outcome.ok).toBe(false);
    expect(!outcome.ok && outcome.error.code).toBe("skill.error.tool");
    expect(!outcome.ok && outcome.error.message).toContain("Customer not found");
  });

  it("says a request for more input is not supported yet, instead of failing silently", async () => {
    const { invoker: inv } = invoker([
      rpcResult(1, { resultType: "input_required", inputRequests: {}, requestState: "x" }),
    ]);
    const { outcome } = await inv.invoke(invocation());
    expect(!outcome.ok && outcome.error.code).toBe("skill.error.input_required");
  });

  it("goes straight to a session for a server known to speak 2025-11-25", async () => {
    const { egress, invoker: inv } = invoker([
      rpcResult(1, { protocolVersion: "2025-11-25", capabilities: {} }),
      respond(202, ""),
      rpcResult(2, { content: [{ type: "text", text: "ok" }] }),
    ]);
    const result = await inv.invoke(
      invocation({ mcp: { tool: "get-customer", protocolVersion: "2025-11-25" } }),
    );
    expect(result.outcome).toEqual({ ok: true, data: "ok" });
    expect(bodyOf(egress.requests[0])["method"]).toBe("initialize");
  });

  it("retries once a server error only when the skill is idempotent", async () => {
    // The retry is a new JSON-RPC request, so its answer carries the next id.
    const once = invoker([
      respond(503, ""),
      rpcResult(2, { content: [{ type: "text", text: "ok" }] }),
    ]);
    expect((await once.invoker.invoke(invocation({ idempotent: true }))).outcome.ok).toBe(true);
    expect(once.egress.requests).toHaveLength(2);

    const never = invoker([respond(503, "")]);
    const { outcome } = await never.invoker.invoke(invocation());
    expect(!outcome.ok && outcome.error.code).toBe("skill.error.http");
    expect(never.egress.requests).toHaveLength(1);
  });

  it("names timeouts and blocked addresses like the other skills", async () => {
    const slow = await invoker([{ kind: "timeout" }]).invoker.invoke(invocation());
    expect(!slow.outcome.ok && slow.outcome.error.code).toBe("skill.error.timeout");
    const blocked = await invoker([{ kind: "blocked", reason: "x" }]).invoker.invoke(invocation());
    expect(!blocked.outcome.ok && blocked.outcome.error.code).toBe("skill.error.blocked");
  });
});

describe("RoutingSkillInvoker", () => {
  it("sends mcp skills to the MCP invoker and everything else to the HTTP one", async () => {
    const seen: string[] = [];
    const fake = (name: string): SkillInvoker => ({
      invoke: () => {
        seen.push(name);
        return Promise.resolve({ outcome: { ok: true, data: null }, durationMs: 0 });
      },
    });
    const router = new RoutingSkillInvoker({ http: fake("http"), mcp: fake("mcp") });
    await router.invoke(invocation());
    await router.invoke(invocation({ kind: "webhook" }));
    await router.invoke(invocation({ kind: "http" }));
    expect(seen).toEqual(["mcp", "http", "http"]);
  });
});
