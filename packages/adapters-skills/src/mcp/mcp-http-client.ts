import { isJsonObject, type JsonObject, type JsonValue } from "@chatbot/domain";
import type {
  EgressHttpClient,
  EgressResult,
  McpDiscovery,
  McpToolInfo,
  McpToolLister,
} from "@chatbot/ports";

/**
 * A minimal MCP client over Streamable HTTP, written against the egress port so every request goes
 * through the SSRF-safe client (the SDK's transports open their own connections, which the
 * platform forbids). Only what the platform needs: `tools/list` and `tools/call`.
 *
 * Revision 2026-07-28 first: stateless, every request carries `MCP-Protocol-Version`,
 * `Mcp-Method` (and `Mcp-Name` for a call) and its version and client info in `_meta`. A server
 * that does not speak it gets the 2025 flow: `initialize`, `notifications/initialized`, then the
 * request with the session id it handed out. The old HTTP+SSE transport is not supported.
 */

export const MODERN_VERSION = "2026-07-28";
/** Newest first. The first one is offered in `initialize`; the others are accepted back. */
export const LEGACY_VERSIONS: readonly string[] = ["2025-11-25", "2025-06-18", "2025-03-26"];
const ACCEPT = "application/json, text/event-stream";
const MAX_LIST_BYTES = 1_048_576;
const MAX_CALL_BYTES = 262_144;
const MAX_PAGES = 10;
const MAX_TOOLS = 200;
const RETRY_DELAY_MS = 250;
const REASON_CHARS = 300;
/** JSON-RPC errors only a server of revision 2026-07-28 sends: it is modern, do not fall back. */
const HEADER_MISMATCH = -32020;
const MISSING_CAPABILITY = -32021;
const UNSUPPORTED_VERSION = -32022;

export interface McpClientInfo {
  readonly name: string;
  readonly version: string;
}

export interface McpHttpClientDeps {
  readonly egress: EgressHttpClient;
  readonly clientInfo?: McpClientInfo;
  /** Pause before the single retry. Injectable so tests do not wait. */
  readonly sleep?: (ms: number) => Promise<void>;
}

interface Target {
  readonly url: string;
  readonly bearerToken?: string;
  readonly timeoutMs: number;
  readonly maxBytes: number;
}

/** Why a request did not produce a JSON-RPC result. */
export type McpFailure =
  | { readonly type: "egress"; readonly result: Exclude<EgressResult, { kind: "response" }> }
  | { readonly type: "http"; readonly status: number; readonly excerpt: string }
  | { readonly type: "rpc"; readonly code: number; readonly message: string }
  | { readonly type: "bad_response" };

export type McpExchange =
  | { readonly ok: true; readonly result: JsonObject; readonly protocolVersion: string }
  | { readonly ok: false; readonly failure: McpFailure };

export interface McpCallInput {
  readonly url: string;
  readonly bearerToken?: string;
  readonly timeoutMs: number;
  /** The revision learned at discovery. A 2025 one skips the probe and opens a session at once. */
  readonly protocolVersion?: string;
  readonly tool: string;
  readonly arguments: JsonObject;
  /** Extra `_meta` keys (vendor-prefixed) for the server. */
  readonly meta?: JsonObject;
}

type Reply =
  | {
      readonly kind: "result";
      readonly result: JsonObject;
      readonly headers: Record<string, string>;
    }
  | { readonly kind: "failure"; readonly failure: McpFailure; readonly fallBack?: string };

interface Session {
  readonly version: string;
  readonly headers: Readonly<Record<string, string>>;
}

export class McpHttpClient implements McpToolLister {
  private readonly clientInfo: McpClientInfo;
  private readonly sleep: (ms: number) => Promise<void>;
  private nextId = 1;

  constructor(private readonly deps: McpHttpClientDeps) {
    this.clientInfo = deps.clientInfo ?? { name: "chatbot-platform", version: "1.0.0" };
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async listTools(input: {
    readonly url: string;
    readonly bearerToken?: string;
    readonly timeoutMs: number;
  }): Promise<McpDiscovery> {
    const target: Target = { ...input, maxBytes: MAX_LIST_BYTES };
    const tools: McpToolInfo[] = [];
    let cursor: string | undefined;
    let version: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const exchange = await this.exchange(
        target,
        "tools/list",
        cursor === undefined ? {} : { cursor },
        undefined,
        version,
      );
      if (!exchange.ok) return { ok: false, reason: describeFailure(exchange.failure) };
      version = exchange.protocolVersion;
      const list = exchange.result["tools"];
      if (!Array.isArray(list)) return { ok: false, reason: "The server's tool list is not valid" };
      for (const item of list) {
        const parsed = toToolInfo(item);
        if (parsed !== undefined && tools.length < MAX_TOOLS) tools.push(parsed);
      }
      const next = exchange.result["nextCursor"];
      if (typeof next !== "string" || next === "") break;
      cursor = next;
    }
    return { ok: true, protocolVersion: version ?? MODERN_VERSION, tools };
  }

  /** One `tools/call`, retried once on a timeout, lost connection or 5xx when `retry` is set. */
  async callTool(input: McpCallInput, retry: boolean): Promise<McpExchange> {
    const target: Target = { ...input, maxBytes: MAX_CALL_BYTES };
    const params: JsonObject = { name: input.tool, arguments: input.arguments };
    const send = () =>
      this.exchange(target, "tools/call", params, input.tool, input.protocolVersion, input.meta);
    const first = await send();
    if (first.ok || !retry || !isRetryable(first.failure)) return first;
    await this.sleep(RETRY_DELAY_MS);
    return send();
  }

  /** A request in the revision the server speaks, falling back to a 2025 session when needed. */
  private async exchange(
    target: Target,
    method: string,
    params: JsonObject,
    name: string | undefined,
    knownVersion: string | undefined,
    meta?: JsonObject,
  ): Promise<McpExchange> {
    let legacyVersion: string | undefined =
      knownVersion !== undefined && LEGACY_VERSIONS.includes(knownVersion)
        ? knownVersion
        : undefined;
    if (legacyVersion === undefined) {
      const reply = await this.post(target, this.modernHeaders(target, method, name), {
        jsonrpc: "2.0",
        id: this.id(),
        method,
        params: { ...params, _meta: { ...this.modernMeta(), ...(meta ?? {}) } },
      });
      if (reply.kind === "result") {
        return { ok: true, result: reply.result, protocolVersion: MODERN_VERSION };
      }
      if (reply.fallBack === undefined) return { ok: false, failure: reply.failure };
      legacyVersion = reply.fallBack;
    }

    const session = await this.initialize(target, legacyVersion);
    if (!session.ok) return session;
    const reply = await this.post(
      target,
      { ...this.baseHeaders(target), ...session.session.headers },
      { jsonrpc: "2.0", id: this.id(), method, params },
    );
    return reply.kind === "result"
      ? { ok: true, result: reply.result, protocolVersion: session.session.version }
      : { ok: false, failure: reply.failure };
  }

  private async initialize(
    target: Target,
    offered: string,
  ): Promise<{ ok: true; session: Session } | { ok: false; failure: McpFailure }> {
    const init = await this.post(
      target,
      this.baseHeaders(target),
      {
        jsonrpc: "2.0",
        id: this.id(),
        method: "initialize",
        params: { protocolVersion: offered, capabilities: {}, clientInfo: { ...this.clientInfo } },
      },
      ["mcp-session-id"],
    );
    if (init.kind === "failure") return { ok: false, failure: init.failure };
    const agreed = init.result["protocolVersion"];
    const version = typeof agreed === "string" && agreed !== "" ? agreed : offered;
    const sessionId = init.headers["mcp-session-id"];
    const headers: Record<string, string> = {
      "mcp-protocol-version": version,
      ...(sessionId === undefined ? {} : { "mcp-session-id": sessionId }),
    };
    // A notification: the answer is 202 with no body. Its outcome does not decide anything.
    await this.deps.egress.request({
      method: "POST",
      url: target.url,
      headers: { ...this.baseHeaders(target), ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      timeoutMs: target.timeoutMs,
      maxResponseBytes: 1_024,
    });
    return { ok: true, session: { version, headers } };
  }

  private async post(
    target: Target,
    headers: Readonly<Record<string, string>>,
    body: JsonObject,
    responseHeaders?: readonly string[],
  ): Promise<Reply> {
    const result = await this.deps.egress.request({
      method: "POST",
      url: target.url,
      headers,
      body: JSON.stringify(body),
      timeoutMs: target.timeoutMs,
      maxResponseBytes: target.maxBytes,
      ...(responseHeaders === undefined ? {} : { responseHeaders }),
    });
    if (result.kind !== "response") return { kind: "failure", failure: { type: "egress", result } };
    const message = result.truncated ? undefined : findResponse(result.body, body["id"]);
    if (result.status < 200 || result.status >= 300) {
      return {
        kind: "failure",
        failure: { type: "http", status: result.status, excerpt: result.body.slice(0, 500) },
        ...fallBackFor(result.status, message),
      };
    }
    if (message === undefined) return { kind: "failure", failure: { type: "bad_response" } };
    const error = message["error"];
    if (isJsonObject(error)) {
      return { kind: "failure", failure: rpcFailure(error) };
    }
    const value = message["result"];
    if (!isJsonObject(value)) return { kind: "failure", failure: { type: "bad_response" } };
    return { kind: "result", result: value, headers: { ...(result.headers ?? {}) } };
  }

  private id(): number {
    const id = this.nextId;
    this.nextId += 1;
    return id;
  }

  private baseHeaders(target: Target): Record<string, string> {
    return {
      "content-type": "application/json",
      accept: ACCEPT,
      ...(target.bearerToken === undefined
        ? {}
        : { authorization: `Bearer ${target.bearerToken}` }),
    };
  }

  private modernHeaders(
    target: Target,
    method: string,
    name: string | undefined,
  ): Record<string, string> {
    return {
      ...this.baseHeaders(target),
      "mcp-protocol-version": MODERN_VERSION,
      "mcp-method": method,
      ...(name === undefined ? {} : { "mcp-name": name }),
    };
  }

  private modernMeta(): JsonObject {
    return {
      "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { ...this.clientInfo },
    };
  }
}

function rpcFailure(error: JsonObject): McpFailure {
  const code = typeof error["code"] === "number" ? error["code"] : 0;
  const message = typeof error["message"] === "string" ? error["message"] : "";
  return { type: "rpc", code, message: message.slice(0, REASON_CHARS) };
}

/**
 * Whether a refused modern request means "this server speaks 2025": an error status whose body is
 * not one of the errors only a 2026-07-28 server sends. An unsupported-version answer that lists
 * a 2025 revision is followed with that revision.
 */
function fallBackFor(status: number, message: JsonObject | undefined): { fallBack?: string } {
  if (status !== 400 && status !== 404 && status !== 405) return {};
  const error = message?.["error"];
  const code = isJsonObject(error) ? error["code"] : undefined;
  if (code === UNSUPPORTED_VERSION && isJsonObject(error)) {
    const data = error["data"];
    const supported = isJsonObject(data) ? data["supported"] : undefined;
    const legacy = Array.isArray(supported)
      ? LEGACY_VERSIONS.find((v) => supported.includes(v))
      : undefined;
    return legacy === undefined ? {} : { fallBack: legacy };
  }
  if (code === HEADER_MISMATCH || code === MISSING_CAPABILITY) return {};
  if (status === 404 && code === -32601) return {}; // a modern server without the method
  return { fallBack: LEGACY_VERSIONS[0] ?? "2025-11-25" };
}

/** The JSON-RPC response for `id` in a JSON body or an SSE stream. */
function findResponse(body: string, id: JsonValue | undefined): JsonObject | undefined {
  const text = body.trim();
  if (text === "") return undefined;
  const candidates: unknown[] = [];
  if (text.startsWith("{")) {
    candidates.push(parse(text));
  } else {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data !== "") candidates.push(parse(data));
    }
  }
  const responses = candidates.filter(
    (c): c is JsonObject => isJsonObject(c) && ("result" in c || "error" in c),
  );
  return responses.find((r) => r["id"] === id) ?? responses.find((r) => r["id"] === null);
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function toToolInfo(item: unknown): McpToolInfo | undefined {
  if (!isJsonObject(item) || typeof item["name"] !== "string" || item["name"] === "") {
    return undefined;
  }
  const description = item["description"];
  return {
    name: item["name"],
    description: typeof description === "string" ? description : "",
    inputSchema: item["inputSchema"] ?? null,
  };
}

const isRetryable = (failure: McpFailure): boolean =>
  (failure.type === "egress" && failure.result.kind !== "blocked") ||
  (failure.type === "http" && failure.status >= 500);

/** Text safe to show the company. Never the server's raw body beyond its own error message. */
export function describeFailure(failure: McpFailure): string {
  switch (failure.type) {
    case "egress":
      if (failure.result.kind === "blocked") {
        return `The server's address is not allowed: ${failure.result.reason}`;
      }
      if (failure.result.kind === "timeout") return "The MCP server did not answer in time";
      return `The MCP server could not be reached: ${failure.result.reason}`;
    case "http":
      if (failure.status === 401) return "The MCP server refused the access token (HTTP 401)";
      if (failure.status === 403) return "The MCP server refused access (HTTP 403)";
      return `The MCP server answered HTTP ${String(failure.status)}`;
    case "rpc":
      return `The MCP server returned an error: ${failure.message || String(failure.code)}`;
    case "bad_response":
      return "The server's answer is not a valid MCP answer";
  }
}
