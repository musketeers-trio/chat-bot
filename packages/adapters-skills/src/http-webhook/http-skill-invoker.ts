import type { JsonObject, JsonValue, ToolError } from "@chatbot/domain";
import type {
  Clock,
  EgressHttpClient,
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

export interface HttpSkillInvokerDeps {
  readonly egress: EgressHttpClient;
  readonly signer: WebhookSigner;
  readonly clock: Clock;
  /** Pause before the single retry. Injectable so tests do not wait. */
  readonly sleep?: (ms: number) => Promise<void>;
}

/**
 * Sends one signed call to a company's endpoint and turns the answer into a `SkillOutcome`.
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

    const body = JSON.stringify(requestBody(call));
    if (new TextEncoder().encode(body).length > MAX_BODY_BYTES) {
      return done(
        fail("skill.error.http", "The arguments are too large to send to the skill", {
          reason: "request_too_large",
        }),
      );
    }

    let result = await this.attempt(call, body);
    if (call.idempotent && isRetryable(result)) {
      await this.sleep(RETRY_DELAY_MS);
      result = await this.attempt(call, body);
    }
    return interpret(call, result, done);
  }

  private attempt(call: SkillInvocation, body: string): Promise<EgressResult> {
    const signed = this.deps.signer.sign({
      secret: call.secret,
      id: call.messageId,
      timestampSeconds: Math.floor(this.deps.clock.now() / 1000),
      payload: body,
    });
    return this.deps.egress.post({
      url: call.url,
      headers: { "content-type": "application/json", ...signed },
      body,
      timeoutMs: call.timeoutMs,
      maxResponseBytes: MAX_RESPONSE_BYTES,
    });
  }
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
