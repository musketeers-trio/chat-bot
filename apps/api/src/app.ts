import { createHash, timingSafeEqual } from "node:crypto";

import {
  domainError,
  isTerminalStatus,
  type BotVersionId,
  type DomainError,
  type TenantId,
} from "@chatbot/domain";
import { cancelRun, handleMessage, startConversation } from "@chatbot/application";
import type { Clock, EventBus, IdGenerator, Logger, Persistence, RunQueue } from "@chatbot/ports";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";

import { ApiError, statusFor } from "./http/errors";
import { toPublicEventData, toPublicMessage, toPublicRun } from "./http/public";

export interface ApiConfig {
  /** MVP: one shared secret for the front. Replaced by per-tenant HMAC in F2. */
  readonly apiKey: string;
  /** MVP: every request belongs to this one tenant. */
  readonly tenantId: TenantId;
  readonly botVersionId: BotVersionId;
  readonly corsOrigins: readonly string[];
  readonly sseHeartbeatMs: number;
}

export interface ApiDeps {
  readonly persistence: Persistence;
  readonly queue: RunQueue;
  readonly events: EventBus;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
  readonly config: ApiConfig;
}

declare module "fastify" {
  interface FastifyRequest {
    requestId: string;
  }
}

const PREFIX = "/api/v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const MAX_TEXT = 8_000;
const ALLOWED_HEADERS = "Authorization, Content-Type, Last-Event-ID, Idempotency-Key, X-Request-Id";

const notFound = (what: string): ApiError =>
  new ApiError(domainError("RESOURCE_NOT_FOUND", `${what} not found`, "tenant"));

const digest = (value: string): Buffer => createHash("sha256").update(value).digest();

export function buildApp(deps: ApiDeps): FastifyInstance {
  const { config } = deps;
  const app = Fastify({ logger: false });
  const expected = digest(config.apiKey);

  const envelope = <T>(request: FastifyRequest, data: T) => ({
    data,
    meta: { request_id: request.requestId },
  });
  const failure = (request: FastifyRequest, error: DomainError) => ({
    error: { code: error.code, message: error.message, details: error.details ?? {} },
    meta: { request_id: request.requestId },
  });

  // A JSON body may be empty (a POST that only creates something) and a bad one is a 422.
  app.addContentTypeParser("application/json", { parseAs: "string" }, (_request, body, done) => {
    if (body === "") {
      done(null, undefined);
      return;
    }
    try {
      done(null, JSON.parse(body as string));
    } catch {
      done(new ApiError(domainError("VALIDATION_FAILED", "The body is not valid JSON", "tenant")));
    }
  });

  app.decorateRequest("requestId", "");

  app.addHook("onRequest", (request, reply, done) => {
    const sent = request.headers["x-request-id"];
    request.requestId = typeof sent === "string" && REQUEST_ID.test(sent) ? sent : deps.ids.next();
    void reply.header("X-Request-Id", request.requestId);

    const origin = request.headers.origin;
    if (origin !== undefined && config.corsOrigins.includes(origin)) {
      void reply
        .header("Access-Control-Allow-Origin", origin)
        .header("Vary", "Origin")
        .header("Access-Control-Expose-Headers", "X-Request-Id");
    }
    if (request.method === "OPTIONS") {
      void reply
        .header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        .header("Access-Control-Allow-Headers", ALLOWED_HEADERS)
        .header("Access-Control-Max-Age", "600")
        .code(204)
        .send();
      return;
    }

    if (request.url.split("?")[0] === `${PREFIX}/health`) {
      done();
      return;
    }
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    // Compare digests so the check takes the same time for any wrong key.
    if (!timingSafeEqual(digest(token), expected)) {
      void reply
        .code(401)
        .send(
          failure(request, domainError("UNAUTHENTICATED", "Missing or invalid API key", "tenant")),
        );
      return;
    }
    done();
  });

  app.setNotFoundHandler((request, reply) => {
    void reply
      .code(404)
      .send(failure(request, domainError("RESOURCE_NOT_FOUND", "Route not found", "tenant")));
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    if (error instanceof ApiError) {
      void reply.code(statusFor(error.domain.code)).send(failure(request, error.domain));
      return;
    }
    const code = (error as { code?: string }).code;
    if (typeof code === "string" && code.startsWith("FST_ERR_CTP")) {
      void reply
        .code(422)
        .send(
          failure(
            request,
            domainError("VALIDATION_FAILED", "The request body is not valid", "tenant"),
          ),
        );
      return;
    }
    deps.logger.error("api.unhandled", {
      requestId: request.requestId,
      errorName: error instanceof Error ? error.name : "unknown",
    });
    void reply
      .code(500)
      .send(failure(request, domainError("INTERNAL_ERROR", "Something went wrong", "platform")));
  });

  const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: DomainError }): T => {
    if (!result.ok) throw new ApiError(result.error);
    return result.value;
  };
  const idParam = (request: FastifyRequest, what: string): string => {
    const id = (request.params as { id?: string }).id ?? "";
    if (!UUID.test(id)) throw notFound(what);
    return id;
  };

  app.get(`${PREFIX}/health`, (request) => envelope(request, { status: "ok" }));

  app.post(`${PREFIX}/conversations`, async (request, reply) => {
    const conversation = unwrap(
      await startConversation(deps, {
        tenantId: config.tenantId,
        botVersionId: config.botVersionId,
      }),
    );
    void reply.code(201);
    return envelope(request, {
      id: conversation.id,
      status: conversation.status,
      created_at: new Date(conversation.createdAt).toISOString(),
    });
  });

  app.get(`${PREFIX}/conversations/:id/messages`, async (request) => {
    const id = idParam(request, "Conversation");
    const items = await deps.persistence.withTenant(config.tenantId, async (r) => {
      const conversation = await r.conversations.get(id as never);
      return conversation === undefined ? undefined : r.items.list(conversation.id);
    });
    if (items === undefined) throw notFound("Conversation");
    return envelope(
      request,
      items.map(toPublicMessage).filter((m) => m !== undefined),
    );
  });

  app.post(`${PREFIX}/conversations/:id/messages`, async (request, reply) => {
    const id = idParam(request, "Conversation");
    const body = request.body as { text?: unknown } | undefined;
    const text = body?.text;
    if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) {
      throw new ApiError(
        domainError(
          "VALIDATION_FAILED",
          `text must be a non-empty string of at most ${String(MAX_TEXT)} characters`,
          "tenant",
          { fields: ["text"] },
        ),
      );
    }
    const accepted = unwrap(
      await handleMessage(deps, {
        tenantId: config.tenantId,
        conversationId: id as never,
        text,
      }),
    );
    void reply.code(202);
    return envelope(request, {
      run: {
        id: accepted.runId,
        status: accepted.status,
        conversation_id: accepted.conversationId,
      },
      message: { id: accepted.userItemId },
    });
  });

  app.get(`${PREFIX}/runs/:id`, async (request) => {
    const id = idParam(request, "Run");
    const run = await deps.persistence.withTenant(config.tenantId, (r) => r.runs.get(id as never));
    if (run === undefined) throw notFound("Run");
    return envelope(request, toPublicRun(run));
  });

  app.post(`${PREFIX}/runs/:id/cancel`, async (request) => {
    const id = idParam(request, "Run");
    const run = unwrap(await cancelRun(deps, { tenantId: config.tenantId, runId: id as never }));
    return envelope(request, toPublicRun(run));
  });

  app.get(`${PREFIX}/runs/:id/events`, async (request, reply) => {
    const id = idParam(request, "Run");
    const run = await deps.persistence.withTenant(config.tenantId, (r) => r.runs.get(id as never));
    if (run === undefined) throw notFound("Run");
    const ref = { tenantId: config.tenantId, runId: run.id };
    const afterId = lastEventId(request);

    // Nothing to replay and nothing coming: there is no stream for this run.
    const backlog = await deps.events.read(ref, { afterId });
    if (backlog.length === 0 && isTerminalStatus(run.status)) return reply.code(204).send();

    reply.hijack();
    const raw = reply.raw;
    const carried: Record<string, string | number | string[]> = {};
    for (const [name, value] of Object.entries(reply.getHeaders())) {
      if (value !== undefined) carried[name] = value;
    }
    raw.writeHead(200, {
      ...carried,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    raw.write("retry: 3000\n\n");

    // Closing the connection only stops this reader. It never cancels the run.
    const stop = { aborted: false };
    const heartbeat = setInterval(() => raw.write(": ping\n\n"), config.sseHeartbeatMs);
    raw.on("close", () => {
      stop.aborted = true;
      clearInterval(heartbeat);
    });
    try {
      for await (const event of deps.events.follow(ref, { afterId, stop })) {
        if (stop.aborted) break;
        raw.write(
          `id: ${String(event.id)}\nevent: ${event.type}\ndata: ${JSON.stringify(toPublicEventData(event))}\n\n`,
        );
      }
    } finally {
      clearInterval(heartbeat);
      if (!raw.writableEnded) raw.end();
    }
    return reply;
  });

  return app;
}

function lastEventId(request: FastifyRequest): number {
  const header = request.headers["last-event-id"];
  const query = (request.query as { last_event_id?: string } | undefined)?.last_event_id;
  const parsed = Number(typeof header === "string" ? header : (query ?? "0"));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}

export type { FastifyReply };
