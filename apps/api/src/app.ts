import { createHash, timingSafeEqual } from "node:crypto";

import {
  asEndUserId,
  asTenantId,
  domainError,
  isTerminalStatus,
  type BotVersionId,
  type DomainError,
  type EndUserId,
  type TenantId,
} from "@chatbot/domain";
import {
  cancelRun,
  decideApproval,
  handleMessage,
  listRunApprovals,
  mintEndUserToken,
  originAllowedFor,
  refreshStaleMcpServers,
  startConversation,
  type ActivityRecorder,
  type ConsoleDeps,
} from "@chatbot/application";
import type { Clock, EventBus, IdGenerator, Logger, Persistence, RunQueue } from "@chatbot/ports";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";

import { registerConsoleRoutes } from "./console-routes";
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
  /** Accounts, companies and keys. Without it those routes do not exist. */
  readonly console?: ConsoleDeps;
  /** Writes the activity log (messages, how runs end). Without it nothing is recorded. */
  readonly activity?: ActivityRecorder;
}

declare module "fastify" {
  interface FastifyRequest {
    requestId: string;
    /** The tenant this request works in: the MVP tenant for the console, the company's own for a company key. */
    tenantId: TenantId;
    /** Set when the request was made with a company API key; empty for the console's shared key. */
    companyId: string;
    /** Who made the call: a company (or the console) with its key, or a person with an end-user token. */
    audience: "tenant" | "end_user";
    /** The company's own id for the person, for an end-user token; empty otherwise. */
    endUserId: string;
    /** The app of the company key that made the call; empty for a key without one and the rest. */
    appId: string;
  }
}

const PREFIX = "/api/v1";

/**
 * The only routes an end-user token reaches (ADR 0010: one token, one audience). Everything else
 * answers 404, so a person cannot tell the console's routes from missing ones. A person reads and
 * decides the pending approvals of their own run, so the embedded chat can ask them in place.
 * (Decision of 2026-12-16: "Cualquier persona del chat"; it replaces "Solo la empresa" of
 * 2026-12-15. The company's own key can still decide any approval of its runs.)
 */
const END_USER_ROUTES: readonly (readonly [method: string, path: RegExp])[] = [
  ["POST", /^\/api\/v1\/conversations$/],
  ["GET", /^\/api\/v1\/conversations$/],
  ["GET", /^\/api\/v1\/conversations\/[^/]+\/messages$/],
  ["POST", /^\/api\/v1\/conversations\/[^/]+\/messages$/],
  ["GET", /^\/api\/v1\/runs\/[^/]+$/],
  ["POST", /^\/api\/v1\/runs\/[^/]+\/cancel$/],
  ["GET", /^\/api\/v1\/runs\/[^/]+\/approvals$/],
  ["POST", /^\/api\/v1\/runs\/[^/]+\/approvals$/],
  ["GET", /^\/api\/v1\/runs\/[^/]+\/events$/],
];
const END_USER_TOKEN_PREFIX = "eu_";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const MAX_TEXT = 8_000;
/** How long the tools read from an MCP server are trusted before reading them again on their own. */
const MCP_REFRESH_MS = 5 * 60_000;
const MAX_END_USER_ID = 128;

const bad = (field: string, message: string): ApiError =>
  new ApiError(domainError("VALIDATION_FAILED", message, "tenant", { fields: [field] }));

/**
 * Who is talking, as the company knows them (`end_user.id`). It is only a label to read the
 * activity log per person, never a credential. Absent means none was sent.
 */
function endUserIdOf(body: unknown): EndUserId | undefined {
  const raw = (body as { end_user?: unknown } | undefined)?.end_user;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const sent = (raw as { id?: unknown }).id;
  if (sent === undefined) return undefined;
  // A whole number is kept as text: before this field was read it was ignored, so a company may
  // already send its numeric user id along with the token, and that must keep working.
  const id =
    typeof sent === "number" && Number.isSafeInteger(sent) && sent >= 0 ? String(sent) : sent;
  if (typeof id !== "string" || id.length === 0 || id.length > MAX_END_USER_ID) {
    throw bad(
      "end_user.id",
      `end_user.id must be a text of 1 to ${String(MAX_END_USER_ID)} characters`,
    );
  }
  return asEndUserId(id);
}

/**
 * The credential of the person who is talking, from `end_user` in a request body. Absent means
 * none was sent. A malformed one is refused here, naming the field, and never echoed back.
 * `idOnlyOk`: the caller already took an `end_user.id`, so a body without a token is fine.
 */
function endUserTokenOf(
  body: unknown,
  idOnlyOk = false,
): { token: string; expiresAt?: number } | undefined {
  const raw = (body as { end_user?: unknown } | undefined)?.end_user;
  if (raw === undefined) return undefined;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw bad("end_user", "end_user must be an object");
  }
  const { token, expires_at: expiresAt } = raw as { token?: unknown; expires_at?: unknown };
  if (token === undefined && idOnlyOk) return undefined;
  if (typeof token !== "string") throw bad("end_user.token", "end_user.token must be a string");
  if (expiresAt === undefined) return { token };
  const parsed = typeof expiresAt === "string" ? Date.parse(expiresAt) : Number.NaN;
  if (Number.isNaN(parsed)) {
    throw bad("end_user.expires_at", "end_user.expires_at must be a date and time with a zone");
  }
  return { token, expiresAt: parsed };
}
const MAX_TITLE = 120;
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
  app.decorateRequest("tenantId", "" as TenantId);
  app.decorateRequest("companyId", "");
  app.decorateRequest("audience", "tenant");
  app.decorateRequest("endUserId", "");
  app.decorateRequest("appId", "");

  /**
   * Who is calling. The console's server sends the shared key (and names the person with
   * X-User-Id). A company calls with its own `mk_live_` key: it works only while the key is not
   * revoked and the company is approved, and it only reaches that company's own data.
   */
  const authenticate = async (
    token: string,
  ): Promise<
    | {
        tenantId: TenantId;
        companyId: string;
        audience: "tenant" | "end_user";
        endUserId: string;
        appId?: string;
      }
    | undefined
  > => {
    // Compare digests so the check takes the same time for any wrong key.
    if (timingSafeEqual(digest(token), expected)) {
      return { tenantId: config.tenantId, companyId: "", audience: "tenant", endUserId: "" };
    }
    if (deps.console === undefined) return undefined;
    if (token.startsWith(END_USER_TOKEN_PREFIX)) {
      // Wrong, expired, revoked and suspended-company all end the same way: undefined.
      if (deps.console.endUserMinter === undefined) return undefined;
      const record = await deps.console.store.findEndUserTokenByHash(
        deps.console.endUserMinter.hash(token),
      );
      if (record === undefined || record.revokedAt !== undefined) return undefined;
      if (record.expiresAt <= deps.clock.now()) return undefined;
      const owner = await deps.console.store.getCompany(record.companyId);
      if (owner?.status !== "approved") return undefined;
      return {
        tenantId: asTenantId(owner.id),
        companyId: owner.id,
        audience: "end_user",
        endUserId: record.externalId,
      };
    }
    if (!token.startsWith("mk_live_")) return undefined;
    const key = await deps.console.store.findKeyByHash(deps.console.minter.hash(token));
    if (key === undefined || key.revokedAt !== undefined) return undefined;
    // The company switched this key off for API calls (it may still serve as its MCP token).
    if (key.apiEnabled === false) return undefined;
    const company = await deps.console.store.getCompany(key.companyId);
    if (company?.status !== "approved") return undefined;
    return {
      tenantId: asTenantId(company.id),
      companyId: company.id,
      audience: "tenant",
      endUserId: "",
      ...(key.appId === undefined ? {} : { appId: key.appId }),
    };
  };

  app.addHook("onRequest", async (request, reply) => {
    const sent = request.headers["x-request-id"];
    request.requestId = typeof sent === "string" && REQUEST_ID.test(sent) ? sent : deps.ids.next();
    void reply.header("X-Request-Id", request.requestId);

    // The platform's own consoles (CORS_ORIGINS). A host company's origins are decided below, per
    // company: there is no global list for them (ADR 0011, point 8).
    const origin = request.headers.origin;
    const allowOrigin = (value: string): void => {
      void reply
        .header("Access-Control-Allow-Origin", value)
        .header("Vary", "Origin")
        .header("Access-Control-Expose-Headers", "X-Request-Id");
    };
    const platformOrigin = origin !== undefined && config.corsOrigins.includes(origin);
    if (origin !== undefined && platformOrigin) allowOrigin(origin);
    // A preflight carries no credential, so the company is not known: any approved company that
    // lists the origin gets the preflight answered. The real request is checked per company.
    const listed = async (): Promise<boolean> =>
      origin !== undefined &&
      deps.console !== undefined &&
      (await deps.console.store.isEmbedOriginListed(origin));
    if (request.method === "OPTIONS") {
      if (origin !== undefined && !platformOrigin && (await listed())) allowOrigin(origin);
      return reply
        .header("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
        .header("Access-Control-Allow-Headers", ALLOWED_HEADERS)
        .header("Access-Control-Max-Age", "600")
        .code(204)
        .send();
    }

    if (request.url.split("?")[0] === `${PREFIX}/health`) return;
    const header = request.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    const who = await authenticate(token);
    if (who === undefined) {
      // The page must be able to read the 401 of an expired token (it asks the host for a new one).
      if (origin !== undefined && !platformOrigin && (await listed())) allowOrigin(origin);
      return reply
        .code(401)
        .send(
          failure(request, domainError("UNAUTHENTICATED", "Missing or invalid API key", "tenant")),
        );
    }
    request.tenantId = who.tenantId;
    request.companyId = who.companyId;
    request.audience = who.audience;
    request.endUserId = who.endUserId;
    request.appId = who.appId ?? "";

    if (who.audience === "end_user") {
      if (
        origin !== undefined &&
        !platformOrigin &&
        deps.console !== undefined &&
        (await originAllowedFor(deps.console, who.companyId, origin))
      ) {
        allowOrigin(origin);
      }
      const path = request.url.split("?")[0] ?? "";
      if (
        !END_USER_ROUTES.some(([method, route]) => method === request.method && route.test(path))
      ) {
        return reply
          .code(404)
          .send(failure(request, domainError("RESOURCE_NOT_FOUND", "Route not found", "tenant")));
      }
    }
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

  /**
   * The console user the front's server says is calling (`X-User-Id`), if any. A header that
   * names no real user is a 401, never silently treated as "no user".
   */
  const callerOf = async (request: FastifyRequest): Promise<string | undefined> => {
    const sent = request.headers["x-user-id"];
    if (request.companyId !== "") {
      // A company API key stands for the company itself, never for a console user.
      if (sent !== undefined) {
        throw new ApiError(domainError("UNAUTHENTICATED", "Missing or invalid API key", "tenant"));
      }
      return undefined;
    }
    if (sent === undefined) return undefined;
    const user =
      typeof sent === "string" && UUID.test(sent) && deps.console !== undefined
        ? await deps.console.store.findUserById(sent)
        : undefined;
    if (user === undefined || user.disabledAt !== undefined) {
      throw new ApiError(domainError("UNAUTHENTICATED", "Sign in to continue", "tenant"));
    }
    return user.id;
  };

  /** A thread that has an owner is invisible (404) to everyone else, and to anonymous callers. */
  const ownedConversation = async (request: FastifyRequest, id: string) => {
    const caller = await callerOf(request);
    const conversation = await deps.persistence.withTenant(request.tenantId, (r) =>
      r.conversations.get(id as never),
    );
    if (conversation === undefined) throw notFound("Conversation");
    if (request.audience === "end_user") {
      // A person sees only the threads opened for them: same company (the tenant above) and the same id.
      if (conversation.endUserId !== request.endUserId) throw notFound("Conversation");
      return conversation;
    }
    if (conversation.userId !== undefined && conversation.userId !== caller) {
      throw notFound("Conversation");
    }
    // A company key reaches only the threads of its own app (a key without an app, those without one).
    if (request.companyId !== "" && (conversation.appId ?? "") !== request.appId) {
      throw notFound("Conversation");
    }
    return conversation;
  };

  /**
   * The app a new thread is for. A company key fixes it (its own app); nothing in the body can name
   * another. A console user may name one of their company's apps (404 for any other).
   */
  const appOfNewThread = async (
    request: FastifyRequest,
    userId: string | undefined,
  ): Promise<string | undefined> => {
    if (request.audience === "end_user") return undefined;
    if (request.companyId !== "") return request.appId === "" ? undefined : request.appId;
    const named = (request.body as { app_id?: unknown } | undefined)?.app_id;
    if (named === undefined || userId === undefined || deps.console === undefined) return undefined;
    const companyId = (await deps.console.store.findUserById(userId))?.companyId;
    const app =
      typeof named === "string" && UUID.test(named) && companyId !== undefined
        ? await deps.console.store.getApp(companyId, named)
        : undefined;
    if (app === undefined) throw notFound("App");
    return app.id;
  };

  /** Same rule for a run, through the thread it belongs to. */
  const ownedRun = async (request: FastifyRequest, id: string) => {
    const run = await deps.persistence.withTenant(request.tenantId, (r) => r.runs.get(id as never));
    if (run === undefined) throw notFound("Run");
    try {
      await ownedConversation(request, run.conversationId);
    } catch (error) {
      if (error instanceof ApiError && error.domain.code === "RESOURCE_NOT_FOUND")
        throw notFound("Run");
      throw error;
    }
    return run;
  };

  app.get(`${PREFIX}/health`, (request) => envelope(request, { status: "ok" }));

  if (deps.console !== undefined) registerConsoleRoutes(app, deps.console, envelope);

  // The use cases seal the person's credential with the server's secrets key.
  const withSecrets = {
    ...deps,
    ...(deps.console?.secrets === undefined ? {} : { secrets: deps.console.secrets }),
  };

  /**
   * The company's backend vouches for one of its people and gets a short-lived token for them
   * (ADR 0010). Only a company key can ask: the console's shared key has no company, and a
   * person's own token never reaches this route.
   */
  app.post(`${PREFIX}/end-user-tokens`, async (request, reply) => {
    if (request.companyId === "" || deps.console === undefined) throw notFound("Resource");
    const raw = (request.body as { end_user?: unknown } | undefined)?.end_user;
    const endUser =
      typeof raw === "object" && raw !== null && !Array.isArray(raw)
        ? (raw as { external_id?: unknown; attributes?: unknown })
        : {};
    const minted = unwrap(
      await mintEndUserToken(deps.console, {
        companyId: request.companyId,
        externalId: endUser.external_id,
        ...("attributes" in endUser ? { attributes: endUser.attributes } : {}),
      }),
    );
    void reply.code(201).header("Cache-Control", "no-store");
    return envelope(request, {
      token: minted.token,
      kind: minted.kind,
      external_id: minted.externalId,
      expires_at: new Date(minted.expiresAt).toISOString(),
    });
  });

  app.post(`${PREFIX}/conversations`, async (request, reply) => {
    // A person's token fixes who is talking; nothing in the body can name somebody else or hand
    // over a credential.
    const viaToken = request.audience === "end_user";
    const endUserId = viaToken ? asEndUserId(request.endUserId) : endUserIdOf(request.body);
    const endUser = viaToken ? undefined : endUserTokenOf(request.body, endUserId !== undefined);
    const userId = await callerOf(request);
    const appId = await appOfNewThread(request, userId);
    const conversation = unwrap(
      await startConversation(withSecrets, {
        tenantId: request.tenantId,
        botVersionId: config.botVersionId,
        ...(appId === undefined ? {} : { appId }),
        ...(endUserId === undefined ? {} : { endUserId }),
        ...(endUser === undefined ? {} : { endUserToken: endUser }),
        ...(userId === undefined ? {} : { userId }),
      }),
    );
    void reply.code(201);
    return envelope(request, {
      id: conversation.id,
      status: conversation.status,
      title: conversation.title ?? null,
      created_at: new Date(conversation.createdAt).toISOString(),
    });
  });

  app.get(`${PREFIX}/conversations`, async (request) => {
    // A person lists the threads opened for them, so the chat can resume after a reload.
    // Otherwise the list is per console user; with a company key keep the id you got on creation.
    let list;
    if (request.audience === "end_user") {
      // A person never carries a console user: `callerOf` refuses the header (401), like every route.
      await callerOf(request);
      const endUserId = asEndUserId(request.endUserId);
      list = await deps.persistence.withTenant(request.tenantId, (r) =>
        r.conversations.listByEndUser(endUserId),
      );
    } else {
      if (request.companyId !== "") throw notFound("Conversation list");
      const userId = await callerOf(request);
      if (userId === undefined) {
        throw new ApiError(domainError("UNAUTHENTICATED", "Sign in to continue", "tenant"));
      }
      list = await deps.persistence.withTenant(request.tenantId, (r) =>
        r.conversations.listByUser(userId),
      );
    }
    return envelope(
      request,
      list.map(({ conversation, updatedAt }) => ({
        id: conversation.id,
        title: conversation.title ?? null,
        status: conversation.status,
        created_at: new Date(conversation.createdAt).toISOString(),
        updated_at: new Date(updatedAt).toISOString(),
      })),
    );
  });

  app.patch(`${PREFIX}/conversations/:id`, async (request) => {
    const id = idParam(request, "Conversation");
    const conversation = await ownedConversation(request, id);
    const title = (request.body as { title?: unknown } | undefined)?.title;
    if (typeof title !== "string" || title.trim() === "" || title.length > MAX_TITLE) {
      throw new ApiError(
        domainError(
          "VALIDATION_FAILED",
          `title must be a non-empty string of at most ${String(MAX_TITLE)} characters`,
          "tenant",
          { fields: ["title"] },
        ),
      );
    }
    await deps.persistence.withTenant(request.tenantId, (r) =>
      r.conversations.rename(conversation.id, title.trim()),
    );
    return envelope(request, { id: conversation.id, title: title.trim() });
  });

  // Permanent: the owner asked for it. A run still in progress for the thread ends in an error.
  app.delete(`${PREFIX}/conversations/:id`, async (request) => {
    const conversation = await ownedConversation(request, idParam(request, "Conversation"));
    await deps.persistence.withTenant(request.tenantId, (r) =>
      r.conversations.delete(conversation.id),
    );
    return envelope(request, { id: conversation.id, deleted: true });
  });

  app.get(`${PREFIX}/conversations/:id/messages`, async (request) => {
    const conversation = await ownedConversation(request, idParam(request, "Conversation"));
    const items = await deps.persistence.withTenant(request.tenantId, (r) =>
      r.items.list(conversation.id),
    );
    return envelope(
      request,
      items.map(toPublicMessage).filter((m) => m !== undefined),
    );
  });

  /*
   * When someone talks to the assistant, the company's MCP servers not read for a while are read
   * again in the background: new tools are registered switched off (for the company to review)
   * and changed ones are switched off. At most one attempt per company every few minutes, so a
   * server that is down is not hammered. Never delays or fails the message.
   */
  const lastMcpRefresh = new Map<string, number>();
  const refreshMcpSoon = async (request: FastifyRequest): Promise<void> => {
    const consoleDeps = deps.console;
    if (consoleDeps === undefined) return;
    // The company: the one of its own API key, or the one of the console user who is chatting.
    let companyId = request.companyId;
    const sent = request.headers["x-user-id"];
    if (companyId === "" && typeof sent === "string" && UUID.test(sent)) {
      companyId = (await consoleDeps.store.findUserById(sent))?.companyId ?? "";
    }
    if (companyId === "") return;
    const now = deps.clock.now();
    if (now - (lastMcpRefresh.get(companyId) ?? -Infinity) < MCP_REFRESH_MS) return;
    lastMcpRefresh.set(companyId, now);
    void refreshStaleMcpServers(consoleDeps, companyId, MCP_REFRESH_MS).catch((error: unknown) => {
      deps.logger.warn("mcp.auto_refresh.failed", {
        error: error instanceof Error ? error.name : "unknown",
      });
    });
  };

  app.post(`${PREFIX}/conversations/:id/messages`, async (request, reply) => {
    const id = idParam(request, "Conversation");
    await ownedConversation(request, id);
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
    const endUser = request.audience === "end_user" ? undefined : endUserTokenOf(request.body);
    const accepted = unwrap(
      await handleMessage(withSecrets, {
        tenantId: request.tenantId,
        conversationId: id as never,
        text,
        ...(endUser === undefined ? {} : { endUserToken: endUser }),
      }),
    );
    await refreshMcpSoon(request);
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
    const run = await ownedRun(request, idParam(request, "Run"));
    return envelope(request, toPublicRun(run));
  });

  app.post(`${PREFIX}/runs/:id/cancel`, async (request) => {
    const id = idParam(request, "Run");
    await ownedRun(request, id);
    const run = unwrap(await cancelRun(deps, { tenantId: request.tenantId, runId: id as never }));
    return envelope(request, toPublicRun(run));
  });

  /* Calls that wait for a person's confirmation before they run. */
  app.get(`${PREFIX}/runs/:id/approvals`, async (request) => {
    const run = await ownedRun(request, idParam(request, "Run"));
    const calls = unwrap(
      await listRunApprovals(deps, { tenantId: request.tenantId, runId: run.id }),
    );
    return envelope(
      request,
      calls.map((c) => ({
        call_id: c.callId,
        skill: c.skill,
        status: c.status,
        input_hash: c.inputHash,
        arguments: c.arguments,
        created_at: new Date(c.createdAt).toISOString(),
      })),
    );
  });

  app.post(`${PREFIX}/runs/:id/approvals`, async (request) => {
    const run = await ownedRun(request, idParam(request, "Run"));
    const body = (request.body ?? {}) as {
      call_id?: unknown;
      decision?: unknown;
      input_hash?: unknown;
    };
    const bad = (field: string, message: string): ApiError =>
      new ApiError(domainError("VALIDATION_FAILED", message, "tenant", { fields: [field] }));
    if (typeof body.call_id !== "string" || body.call_id === "") {
      throw bad("call_id", "call_id must be a non-empty string");
    }
    if (body.decision !== "approve" && body.decision !== "reject") {
      throw bad("decision", "decision must be approve or reject");
    }
    if (typeof body.input_hash !== "string" || body.input_hash === "") {
      throw bad("input_hash", "input_hash must be a non-empty string");
    }
    // Who decided is recorded: the company's key stands for the company, a person's token for that
    // person, a signed-in console user for themself.
    const userId = request.companyId === "" ? await callerOf(request) : undefined;
    const decidedBy =
      request.audience === "end_user"
        ? `end_user:${request.endUserId}`
        : request.companyId !== ""
          ? `company:${request.companyId}`
          : userId === undefined
            ? "api"
            : `user:${userId}`;
    const decided = unwrap(
      await decideApproval(deps, {
        tenantId: request.tenantId,
        runId: run.id,
        callId: body.call_id as never,
        decision: body.decision,
        inputHash: body.input_hash,
        decidedBy,
      }),
    );
    return envelope(request, {
      run: toPublicRun(decided.run),
      approval: {
        call_id: decided.approval.callId,
        skill: decided.approval.skill,
        status: decided.approval.status,
        input_hash: decided.approval.inputHash,
        decided_at:
          decided.approval.decidedAt === undefined
            ? null
            : new Date(decided.approval.decidedAt).toISOString(),
        decided_by: decided.approval.decidedBy ?? null,
      },
    });
  });

  app.get(`${PREFIX}/runs/:id/events`, async (request, reply) => {
    const run = await ownedRun(request, idParam(request, "Run"));
    const ref = { tenantId: request.tenantId, runId: run.id };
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
    let lastSent = afterId;
    let finished = false;
    const heartbeat = setInterval(() => raw.write(": ping\n\n"), config.sseHeartbeatMs);
    raw.on("close", () => {
      stop.aborted = true;
      clearInterval(heartbeat);
      // Closed before the stream reached its end: a dropped connection, worth showing to whoever
      // looks at this person's log. Never throws, never waits.
      if (!finished) {
        void deps.activity?.record({
          key: `stream.disconnected:${run.id}:${request.requestId}`,
          tenantId: request.tenantId,
          conversationId: run.conversationId,
          runId: run.id,
          kind: "stream.disconnected",
          severity: "warn",
          detail: { last_event_id: lastSent },
        });
      }
    });
    try {
      for await (const event of deps.events.follow(ref, { afterId, stop })) {
        if (stop.aborted) break;
        raw.write(
          `id: ${String(event.id)}\nevent: ${event.type}\ndata: ${JSON.stringify(toPublicEventData(event))}\n\n`,
        );
        lastSent = event.id;
      }
      finished = !stop.aborted;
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
