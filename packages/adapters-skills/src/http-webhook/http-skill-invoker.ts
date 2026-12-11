import type { JsonObject, JsonValue, ToolError } from "@chatbot/domain";
import type {
  Clock,
  EgressHttpClient,
  EgressMethod,
  EgressResult,
  SkillInvocation,
  SkillInvocationResult,
  SkillInvoker,
  SkillOutcome,
  WebhookSigner,
} from "@chatbot/ports";

const MAX_BODY_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 65_536;
const EXCERPT_CHARS = 500;
const RETRY_DELAY_MS = 250;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export interface HttpSkillInvokerDeps {
  readonly egress: EgressHttpClient;
  readonly signer: WebhookSigner;
  readonly clock: Clock;
  /** Pause before the single retry. Injectable so tests do not wait. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** What goes on the wire for one invocation, before it is signed. */
interface Built {
  readonly method: EgressMethod;
  readonly url: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

type Prepared =
  | { readonly ok: true; readonly built: Built }
  | { readonly ok: false; readonly outcome: SkillOutcome };

/**
 * Sends one signed call to a company's endpoint and turns the answer into a `SkillOutcome`.
 *
 * Two kinds of skill: a `webhook` gets the platform's JSON envelope as a `POST`; an `http` skill is
 * a plain call to an API the company already has (`{param}` in the path, the query for `GET` and
 * `DELETE`, the JSON body otherwise), optionally with the person's own token as a Bearer.
 *
 * Everything that can go wrong with the company's side is returned as a named error (the model
 * reads it as data); only a bug here would throw.
 */
export class HttpSkillInvoker implements SkillInvoker {
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly deps: HttpSkillInvokerDeps) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  async invoke(call: SkillInvocation): Promise<SkillInvocationResult> {
    const started = this.deps.clock.now();
    const done = (outcome: SkillOutcome, status?: number, excerpt?: string) => ({
      outcome,
      ...(status === undefined ? {} : { status }),
      durationMs: Math.max(0, this.deps.clock.now() - started),
      ...(excerpt === undefined ? {} : { excerpt }),
    });

    const prepared = prepare(call);
    if (!prepared.ok) return done(prepared.outcome);
    const { built } = prepared;
    if (new TextEncoder().encode(built.body).length > MAX_BODY_BYTES) {
      return done(
        fail("skill.error.http", "The arguments are too large to send to the skill", {
          reason: "request_too_large",
        }),
      );
    }

    let result = await this.attempt(call, built);
    if (call.idempotent && isRetryable(result)) {
      await this.sleep(RETRY_DELAY_MS);
      result = await this.attempt(call, built);
    }
    return interpret(call, result, done);
  }

  private attempt(call: SkillInvocation, built: Built): Promise<EgressResult> {
    const signed = this.deps.signer.sign({
      secret: call.secret,
      id: call.messageId,
      timestampSeconds: Math.floor(this.deps.clock.now() / 1000),
      payload: built.body,
    });
    return this.deps.egress.request({
      method: built.method,
      url: built.url,
      headers: { ...built.headers, ...signed },
      body: built.body,
      timeoutMs: call.timeoutMs,
      maxResponseBytes: MAX_RESPONSE_BYTES,
    });
  }
}

const schemaError = (message: string): Prepared => ({
  ok: false,
  outcome: fail("skill.error.schema", message, { direction: "input" }),
});

const isScalar = (v: JsonValue | undefined): v is string | number | boolean =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

function prepare(call: SkillInvocation): Prepared {
  const kind = call.kind ?? "webhook";
  const headers: Record<string, string> = { "content-type": "application/json" };

  if (kind === "webhook") {
    return {
      ok: true,
      built: { method: "POST", url: call.url, body: JSON.stringify(requestBody(call)), headers },
    };
  }

  headers["accept"] = "application/json";
  // Only a plain REST call carries the person's credential, never a webhook.
  if (call.bearerToken !== undefined) headers["authorization"] = `Bearer ${call.bearerToken}`;
  const method = call.method ?? "POST";

  // `{name}` in the URL takes its value from the arguments. A value that could change the route
  // (empty, `.` or `..`, or not a plain value) is refused.
  const used = new Set<string>();
  let problem: string | undefined;
  const filled = call.url.replace(PLACEHOLDER, (_, name: string) => {
    const value = call.arguments[name];
    used.add(name);
    const text = isScalar(value) ? String(value) : "";
    if (text === "" || text === "." || text === "..") {
      problem ??= `The argument "${name}" is needed in the URL and must be a plain, non-empty value`;
      return "";
    }
    return encodeURIComponent(text);
  });
  if (problem !== undefined) return schemaError(problem);

  const rest: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(call.arguments)) {
    if (!used.has(key)) rest[key] = value;
  }

  if (method === "GET" || method === "DELETE") {
    let url: URL;
    try {
      url = new URL(filled);
    } catch {
      return schemaError("The skill's URL is not valid");
    }
    for (const [key, value] of Object.entries(rest)) {
      const values: readonly JsonValue[] = Array.isArray(value) ? (value as JsonValue[]) : [value];
      for (const item of values) {
        if (item === null) continue;
        if (!isScalar(item)) {
          return schemaError(
            `The argument "${key}" cannot be sent in a query: use plain values or lists of them`,
          );
        }
        url.searchParams.append(key, String(item));
      }
    }
    return { ok: true, built: { method, url: url.toString(), body: "", headers } };
  }

  // Only a POST gets a key: a retry must not create twice. It is the same id as `webhook-id`.
  if (method === "POST") headers["idempotency-key"] = call.messageId;
  return { ok: true, built: { method, url: filled, body: JSON.stringify(rest), headers } };
}

function requestBody(call: SkillInvocation): JsonObject {
  return {
    call_id: call.callId,
    skill: call.slug,
    version: call.version,
    arguments: call.arguments,
    ...(call.conversationId === undefined ? {} : { conversation_id: call.conversationId }),
    ...(call.runId === undefined ? {} : { run_id: call.runId }),
    mode: call.mode,
  };
}

const isRetryable = (result: EgressResult): boolean =>
  result.kind === "timeout" ||
  result.kind === "network" ||
  (result.kind === "response" && result.status >= 500);

function interpret(
  call: SkillInvocation,
  result: EgressResult,
  done: (outcome: SkillOutcome, status?: number, excerpt?: string) => SkillInvocationResult,
): SkillInvocationResult {
  switch (result.kind) {
    case "blocked":
      return done(
        fail("skill.error.blocked", "The skill's address is not allowed, so it was not called", {
          reason: "blocked",
        }),
      );
    case "timeout":
      return done(
        fail(
          "skill.error.timeout",
          `The skill "${call.slug}" did not answer within ${String(Math.round(call.timeoutMs / 1000))} seconds`,
          { timeoutMs: call.timeoutMs },
        ),
      );
    case "network":
      return done(
        fail("skill.error.http", `The skill "${call.slug}" could not be reached`, {
          reason: "network",
        }),
      );
    case "response": {
      const excerpt = result.body.slice(0, EXCERPT_CHARS);
      const { status } = result;
      if (status >= 200 && status < 300) {
        return done({ ok: true, data: parseData(result.body, result.truncated) }, status, excerpt);
      }
      if (status >= 300 && status < 400) {
        return done(
          fail("skill.error.http", `The skill "${call.slug}" answered with a redirect`, {
            reason: "redirect",
            status,
          }),
          status,
          excerpt,
        );
      }
      if (status === 401 && call.kind === "http" && call.bearerToken !== undefined) {
        return done(
          fail(
            "skill.error.auth_required",
            "The service did not accept the person's session. Ask them to sign in again.",
            { reason: "unauthorized", status },
          ),
          status,
          excerpt,
        );
      }
      if (status === 403) {
        return done(
          fail(
            "skill.error.forbidden",
            `The company's system refused "${call.slug}" (HTTP 403): the action is not allowed. Tell the person they do not have access to it, and do not call it again.`,
            { reason: "forbidden", status, body: excerpt },
          ),
          status,
          excerpt,
        );
      }
      if (status === 404 || status === 409 || status === 422) {
        return done(
          fail(
            "skill.error.precondition",
            `The company's system could not complete "${call.slug}" (HTTP ${String(status)}) because something it needs is missing or in conflict. Read the details and tell the person what is missing; create it only with another skill you have.`,
            { reason: "precondition", status, body: excerpt },
          ),
          status,
          excerpt,
        );
      }
      if (status >= 400 && status < 500) {
        return done(
          fail(
            "skill.error.http",
            `The skill "${call.slug}" rejected the call (HTTP ${String(status)})`,
            { reason: "client_error", status, body: excerpt },
          ),
          status,
          excerpt,
        );
      }
      return done(
        fail("skill.error.http", `The skill "${call.slug}" failed (HTTP ${String(status)})`, {
          reason: "server_error",
          status,
        }),
        status,
        excerpt,
      );
    }
  }
}

/** Tolerant read: JSON when it is JSON, otherwise the text; a cut answer says it was cut. */
function parseData(text: string, truncated: boolean): JsonValue {
  if (text.trim() === "") return null;
  if (!truncated) {
    try {
      return JSON.parse(text) as JsonValue;
    } catch {
      return text;
    }
  }
  return { truncated: true, text };
}

function fail(code: string, message: string, details: JsonObject): SkillOutcome {
  const error: ToolError = { code, message, details };
  return { ok: false, error };
}
