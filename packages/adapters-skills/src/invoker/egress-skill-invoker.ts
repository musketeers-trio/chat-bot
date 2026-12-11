import type { JsonObject, JsonValue, ToolError } from "@chatbot/domain";
import type {
  Clock,
  EgressHttpClient,
  EgressRequest,
  EgressResult,
  SkillInvocation,
  SkillInvocationResult,
  SkillInvoker,
  SkillOutcome,
  WebhookSigner,
} from "@chatbot/ports";

/** What the model reads is capped, and so is what we keep of an answer for messages. */
const MAX_RESPONSE_BYTES = 64 * 1024;
const EXCERPT_CHARS = 300;
const ERROR_BODY_CHARS = 500;
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

interface Built {
  readonly method: NonNullable<EgressRequest["method"]>;
  readonly url: string;
  readonly body: string;
  /** Headers that depend on the skill kind. The signature is added per attempt. */
  readonly headers: Readonly<Record<string, string>>;
}

type Prepared =
  { readonly ok: true; readonly built: Built } | { readonly ok: false; readonly error: ToolError };

const failure = (code: string, message: string): { ok: false; error: ToolError } => ({
  ok: false,
  error: { code, message },
});

const isScalar = (v: JsonValue | undefined): v is string | number | boolean =>
  typeof v === "string" || typeof v === "number" || typeof v === "boolean";

/** `{name}` in the URL takes its value from the arguments. A value that could change the route is refused. */
function fillPath(url: string, args: JsonObject): { url: string; used: Set<string> } | string {
  const used = new Set<string>();
  let problem: string | undefined;
  const filled = url.replace(PLACEHOLDER, (_, name: string) => {
    const value = args[name];
    used.add(name);
    if (
      !isScalar(value) ||
      String(value) === "" ||
      String(value) === "." ||
      String(value) === ".."
    ) {
      problem ??= `The argument "${name}" is needed in the URL and must be a plain, non-empty value`;
      return "";
    }
    return encodeURIComponent(String(value));
  });
  return problem ?? { url: filled, used };
}

function prepare(call: SkillInvocation): Prepared {
  if (call.kind === "webhook") {
    const body = JSON.stringify({
      call_id: call.callId,
      skill: call.slug,
      version: call.version,
      arguments: call.arguments,
      mode: call.mode,
      ...(call.runId === undefined ? {} : { run_id: call.runId }),
      ...(call.conversationId === undefined ? {} : { conversation_id: call.conversationId }),
    });
    return { ok: true, built: { method: "POST", url: call.url, body, headers: {} } };
  }

  const filled = fillPath(call.url, call.arguments);
  if (typeof filled === "string") return failure("skill.error.schema", filled);
  const rest: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(call.arguments)) {
    if (!filled.used.has(key)) rest[key] = value;
  }

  if (call.method === "GET" || call.method === "DELETE") {
    let url: URL;
    try {
      url = new URL(filled.url);
    } catch {
      return failure("skill.error.schema", "The skill's URL is not valid");
    }
    for (const [key, value] of Object.entries(rest)) {
      const values: readonly JsonValue[] = Array.isArray(value) ? (value as JsonValue[]) : [value];
      for (const item of values) {
        if (item === null) continue;
        if (!isScalar(item)) {
          return failure(
            "skill.error.schema",
            `The argument "${key}" cannot be sent in a query: use plain values or lists of them`,
          );
        }
        url.searchParams.append(key, String(item));
      }
    }
    return { ok: true, built: { method: call.method, url: url.toString(), body: "", headers: {} } };
  }

  return {
    ok: true,
    built: {
      method: call.method,
      url: filled.url,
      body: JSON.stringify(rest),
      // Only a POST gets a key: a retry must not create twice. The same id as `webhook-id`.
      headers: call.method === "POST" ? { "Idempotency-Key": call.messageId } : {},
    },
  };
}

function parseBody(text: string, truncated: boolean): JsonValue {
  if (truncated) return { truncated: true, content: text };
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text) as JsonValue;
  } catch {
    return text;
  }
}

function interpret(
  result: EgressResult,
  withCredential: boolean,
): {
  outcome: SkillOutcome;
  retry: boolean;
  status?: number;
  excerpt?: string;
} {
  switch (result.kind) {
    case "blocked":
      return {
        outcome: failure("skill.error.blocked", `The call was not allowed: ${result.reason}`),
        retry: false,
      };
    case "timeout":
      return {
        outcome: failure("skill.error.timeout", "The service did not answer in time"),
        retry: true,
      };
    case "network":
      return {
        outcome: failure("skill.error.http", `The service could not be reached: ${result.reason}`),
        retry: true,
      };
    case "response": {
      const excerpt = result.body.slice(0, EXCERPT_CHARS);
      const { status } = result;
      if (status >= 200 && status < 300) {
        return {
          outcome: { ok: true, data: parseBody(result.body, result.truncated) },
          retry: false,
          status,
          excerpt,
        };
      }
      if (status === 401 && withCredential) {
        return {
          outcome: failure(
            "skill.error.auth_required",
            "The service did not accept the person's session. Ask them to sign in again.",
          ),
          retry: false,
          status,
          excerpt,
        };
      }
      const detail = result.body.trim().slice(0, ERROR_BODY_CHARS);
      const message =
        status >= 300 && status < 400
          ? `The service answered with a redirect (${String(status)}), which is not followed`
          : `The service answered ${String(status)}${detail === "" ? "" : `: ${detail}`}`;
      return {
        outcome: failure("skill.error.http", message),
        retry: status >= 500,
        status,
        excerpt,
      };
    }
  }
}

/**
 * Calls a company's endpoint for one skill invocation: the platform's signed envelope (`webhook`)
 * or a plain REST call (`http`). Every call goes through the egress client. Failures of the
 * company's side are returned as named errors for the model; nothing here throws for them.
 */
export class EgressSkillInvoker implements SkillInvoker {
  constructor(
    private readonly deps: {
      readonly egress: EgressHttpClient;
      readonly signer: WebhookSigner;
      readonly clock: Clock;
    },
  ) {}

  async invoke(call: SkillInvocation): Promise<SkillInvocationResult> {
    const startedAt = this.deps.clock.now();
    const prepared = prepare(call);
    if (!prepared.ok) {
      return { outcome: prepared, durationMs: this.deps.clock.now() - startedAt };
    }
    const { built } = prepared;
    const attempts = call.idempotent ? 2 : 1;
    // Only a plain REST call carries the person's credential, never a webhook.
    const bearer = call.kind === "http" ? call.bearerToken : undefined;
    let last = interpret({ kind: "timeout" }, false);
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const signature = this.deps.signer.sign({
        secret: call.secret,
        id: call.messageId,
        timestampSeconds: Math.floor(this.deps.clock.now() / 1000),
        payload: built.body,
      });
      const result = await this.deps.egress.request({
        method: built.method,
        url: built.url,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...built.headers,
          ...(bearer === undefined ? {} : { Authorization: `Bearer ${bearer}` }),
          ...signature,
        },
        body: built.body,
        timeoutMs: call.timeoutMs,
        maxResponseBytes: MAX_RESPONSE_BYTES,
      });
      last = interpret(result, bearer !== undefined);
      if (!last.retry) break;
    }
    return {
      outcome: last.outcome,
      ...(last.status === undefined ? {} : { status: last.status }),
      durationMs: this.deps.clock.now() - startedAt,
      ...(last.excerpt === undefined ? {} : { excerpt: last.excerpt }),
    };
  }
}
