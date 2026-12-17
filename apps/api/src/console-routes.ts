import {
  acknowledgeNotice,
  approveCompany,
  changeOwnPassword,
  checkByokModels,
  createStaff,
  createApp,
  createKey,
  createSkill,
  getApp,
  listApps,
  updateApp,
  deleteSkill,
  embedAppearanceOfCompany,
  embedConfigOfCompany,
  getCompany,
  getEmbedConfig,
  getOwnCompany,
  getSettings,
  listCompanies,
  listClientActivity,
  keysReadyForMcp,
  listKeys,
  listLog,
  listProviders,
  listSkills,
  listUsers,
  login,
  reactivateCompany,
  registerCompany,
  rejectCompany,
  removeByok,
  resetPassword,
  resubmitCompany,
  revokeKey,
  rotateSkillSecret,
  saveByok,
  saveEmbedConfig,
  saveRules,
  setSkillSource,
  saveSettings,
  setCap,
  setUserDisabled,
  suspendCompany,
  testByok,
  testSkill,
  updateSkill,
  connectMcpServer,
  deleteMcpServer,
  listMcpServers,
  syncMcpServer,
  updateKey,
  updateMcpServer,
  type McpServerResult,
  type Actor,
  type ConsoleDeps,
} from "@chatbot/application";
import { domainError, type DomainError, type Result } from "@chatbot/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { ApiError } from "./http/errors";
import {
  toPublicApp,
  toPublicClientEvent,
  toPublicCompany,
  toPublicEmbedConfig,
  toPublicEmbedPage,
  toPublicKey,
  toPublicLog,
  toPublicMcpServer,
  toPublicSkill,
  toPublicUser,
  toPublicUserRow,
} from "./http/public";

const PREFIX = "/api/v1";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60_000;
const MAX_TRACKED = 10_000;

/** Every field a body may carry; each is validated by the use case that reads it. */
interface Body {
  readonly name?: unknown;
  readonly config?: unknown;
  readonly app_id?: unknown;
  readonly rule?: unknown;
  readonly company?: unknown;
  readonly company_id?: unknown;
  readonly email?: unknown;
  readonly password?: unknown;
  readonly settings?: unknown;
  readonly cap?: unknown;
  readonly limits?: unknown;
  readonly rules?: unknown;
  readonly reason?: unknown;
  readonly provider?: unknown;
  readonly model?: unknown;
  readonly secret?: unknown;
  readonly api_enabled?: unknown;
  readonly mcp_enabled?: unknown;
  readonly api_key_id?: unknown;
  readonly current_password?: unknown;
  readonly new_password?: unknown;
  readonly label?: unknown;
  readonly rpm?: unknown;
  readonly monthly_tokens?: unknown;
  readonly only_my_business?: unknown;
  readonly no_prices?: unknown;
  readonly handoff?: unknown;
  readonly hide_personal_data?: unknown;
  readonly extra?: unknown;
  readonly slug?: unknown;
  readonly description?: unknown;
  readonly url?: unknown;
  readonly input_schema?: unknown;
  readonly kind?: unknown;
  readonly method?: unknown;
  readonly access?: unknown;
  readonly auth?: unknown;
  readonly confirm?: unknown;
  readonly timeout_ms?: unknown;
  readonly idempotent?: unknown;
  readonly enabled?: unknown;
  readonly theme?: unknown;
  readonly greeting?: unknown;
  readonly allowed_origins?: unknown;
  readonly skill_source?: unknown;
  readonly arguments?: unknown;
  readonly token?: unknown;
}

const bodyOf = (request: FastifyRequest): Body => {
  const body = request.body;
  return typeof body === "object" && body !== null && !Array.isArray(body) ? body : {};
};
/** The JSON types an optional body field may be checked against. */
interface TypeOf {
  readonly string: string;
  readonly number: number;
  readonly boolean: boolean;
}
const text = (value: unknown): string => (typeof value === "string" ? value : "");
/**
 * An app's configuration from snake_case to the record's names. Anything unexpected is passed on
 * as it is, so the use case can refuse it and name the field.
 */
const appConfigOf = (value: unknown): unknown => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const { rules_set: rulesSet, ...rest } = value as Record<string, unknown>;
  if (rulesSet === undefined) return rest;
  if (typeof rulesSet !== "object" || rulesSet === null || Array.isArray(rulesSet))
    return { ...rest, rulesSet };
  const r = rulesSet as Record<string, unknown>;
  return {
    ...rest,
    rulesSet: {
      onlyMyBusiness: r["only_my_business"],
      noPrices: r["no_prices"],
      handoff: r["handoff"],
      hidePersonalData: r["hide_personal_data"],
      extra: r["extra"],
    },
  };
};
const limitsOf = (value: unknown): { rpm: number; monthlyTokens: number } => {
  const v = typeof value === "object" && value !== null ? (value as Body) : {};
  return { rpm: Number(v.rpm), monthlyTokens: Number(v.monthly_tokens) };
};
const rulesOf = (value: unknown) => {
  const v = typeof value === "object" && value !== null ? (value as Body) : {};
  return {
    onlyMyBusiness: v.only_my_business as boolean,
    noPrices: v.no_prices as boolean,
    handoff: v.handoff as boolean,
    hidePersonalData: v.hide_personal_data as boolean,
    extra: v.extra === undefined ? "" : (v.extra as string),
  };
};

/**
 * Accounts and console routes. The front's server holds the shared Bearer key and names the
 * signed-in user with `X-User-Id`; the browser never talks to this API directly. Authorization
 * is decided here from that user's stored role and company, never from anything the client says.
 */
export function registerConsoleRoutes(
  app: FastifyInstance,
  deps: ConsoleDeps,
  envelope: <T>(request: FastifyRequest, data: T) => { data: T; meta: { request_id: string } },
): void {
  const unwrap = <T>(result: Result<T, DomainError>): T => {
    if (!result.ok) throw new ApiError(result.error);
    return result.value;
  };

  /** Console routes belong to the console's own key. A company key reaching them is out of scope: 404. */
  const consoleOnly = (request: FastifyRequest): void => {
    if (request.companyId !== "") {
      throw new ApiError(domainError("RESOURCE_NOT_FOUND", "Route not found", "tenant"));
    }
  };

  const actorOf = async (request: FastifyRequest): Promise<Actor> => {
    consoleOnly(request);
    const id = request.headers["x-user-id"];
    const user =
      typeof id === "string" && UUID.test(id) ? await deps.store.findUserById(id) : undefined;
    // A turned-off account stops working at once, even with a session that is still valid.
    if (user === undefined || user.disabledAt !== undefined) {
      throw new ApiError(domainError("UNAUTHENTICATED", "Sign in to continue", "tenant"));
    }
    return {
      userId: user.id,
      role: user.role,
      ...(user.companyId === undefined ? {} : { companyId: user.companyId }),
    };
  };

  /** An optional field of a known type. A value of another type is refused, never ignored. */
  const optional = <K extends keyof TypeOf>(
    value: unknown,
    field: string,
    type: K,
  ): TypeOf[K] | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== type) {
      throw new ApiError(
        domainError("VALIDATION_FAILED", `${field} must be a ${type}`, "tenant", {
          fields: [field],
        }),
      );
    }
    return value as TypeOf[K];
  };

  /**
   * Some routes are for the company's console users **and** for its own API key, so a company can
   * set itself up from its own systems (skills, its provider key). A company key stands for the
   * company itself.
   */
  const companyActorOf = async (request: FastifyRequest): Promise<Actor> =>
    request.companyId === ""
      ? actorOf(request)
      : { userId: `key:${request.companyId}`, role: "company", companyId: request.companyId };

  const idParam = (request: FastifyRequest): string => {
    const id = (request.params as { id?: string }).id ?? "";
    if (!UUID.test(id))
      throw new ApiError(domainError("RESOURCE_NOT_FOUND", "Resource not found", "tenant"));
    return id;
  };

  // Failed logins per email, in memory. One instance only (the MVP); a shared store comes with F5.
  const failures = new Map<string, { count: number; resetAt: number }>();
  const throttled = (email: string): boolean => {
    const entry = failures.get(email);
    if (entry === undefined) return false;
    if (entry.resetAt <= Date.now()) {
      failures.delete(email);
      return false;
    }
    return entry.count >= MAX_FAILURES;
  };
  const recordFailure = (email: string): void => {
    if (failures.size >= MAX_TRACKED) failures.clear();
    const entry = failures.get(email);
    if (entry === undefined || entry.resetAt <= Date.now()) {
      failures.set(email, { count: 1, resetAt: Date.now() + WINDOW_MS });
    } else {
      entry.count += 1;
    }
  };

  app.post(`${PREFIX}/auth/register`, async (request, reply) => {
    consoleOnly(request);
    const b = bodyOf(request);
    const account = unwrap(
      await registerCompany(deps, {
        company: text(b.company),
        email: text(b.email),
        password: text(b.password),
      }),
    );
    void reply.code(201);
    return envelope(request, {
      user: toPublicUser(account.user),
      company: account.company === undefined ? null : toPublicCompany(account.company),
    });
  });

  app.post(`${PREFIX}/auth/login`, async (request) => {
    consoleOnly(request);
    const b = bodyOf(request);
    const email = text(b.email).trim().toLowerCase();
    if (throttled(email)) {
      throw new ApiError(
        domainError("RATE_LIMIT_EXCEEDED", "Demasiados intentos. Espera unos minutos.", "tenant"),
      );
    }
    const result = await login(deps, { email, password: text(b.password) });
    if (!result.ok) {
      if (result.error.code === "UNAUTHENTICATED") recordFailure(email);
      throw new ApiError(result.error);
    }
    failures.delete(email);
    return envelope(request, {
      user: toPublicUser(result.value.user),
      company: result.value.company === undefined ? null : toPublicCompany(result.value.company),
    });
  });

  app.get(`${PREFIX}/me`, async (request) => {
    const actor = await actorOf(request);
    const user = await deps.store.findUserById(actor.userId);
    const company =
      actor.companyId === undefined ? undefined : await deps.store.getCompany(actor.companyId);
    return envelope(request, {
      user: user === undefined ? null : toPublicUser(user),
      company: company === undefined ? null : toPublicCompany(company),
    });
  });

  app.get(`${PREFIX}/me/settings`, async (request) =>
    envelope(request, { settings: unwrap(await getSettings(deps, await actorOf(request))) }),
  );
  app.put(`${PREFIX}/me/settings`, async (request) => {
    const actor = await actorOf(request);
    return envelope(request, {
      settings: unwrap(await saveSettings(deps, actor, bodyOf(request).settings)),
    });
  });

  app.post(`${PREFIX}/me/password`, async (request) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    unwrap(
      await changeOwnPassword(deps, actor, {
        current: text(b.current_password),
        next: text(b.new_password),
      }),
    );
    return envelope(request, { changed: true });
  });

  /* platform team */
  app.get(`${PREFIX}/users`, async (request) =>
    envelope(request, unwrap(await listUsers(deps, await actorOf(request))).map(toPublicUserRow)),
  );
  app.post(`${PREFIX}/users`, async (request, reply) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const user = unwrap(
      await createStaff(deps, actor, { email: text(b.email), password: text(b.password) }),
    );
    void reply.code(201);
    return envelope(request, toPublicUserRow({ user }));
  });
  app.post(`${PREFIX}/users/:id/password`, async (request) => {
    const actor = await actorOf(request);
    const user = unwrap(
      await resetPassword(deps, actor, idParam(request), text(bodyOf(request).password)),
    );
    return envelope(request, toPublicUserRow({ user }));
  });
  for (const [action, disabled] of [
    ["disable", true],
    ["enable", false],
  ] as const) {
    app.post(`${PREFIX}/users/:id/${action}`, async (request) => {
      const actor = await actorOf(request);
      const user = unwrap(await setUserDisabled(deps, actor, idParam(request), disabled));
      return envelope(request, toPublicUserRow({ user }));
    });
  }
  app.get(`${PREFIX}/companies`, async (request) =>
    envelope(
      request,
      unwrap(await listCompanies(deps, await actorOf(request))).map(toPublicCompany),
    ),
  );
  app.get(`${PREFIX}/companies/:id`, async (request) =>
    envelope(
      request,
      toPublicCompany(unwrap(await getCompany(deps, await actorOf(request), idParam(request)))),
    ),
  );
  app.post(`${PREFIX}/companies/:id/approve`, async (request) => {
    const actor = await actorOf(request);
    const cap = bodyOf(request).cap;
    const company = unwrap(
      await approveCompany(
        deps,
        actor,
        idParam(request),
        cap === undefined ? {} : { cap: limitsOf(cap) },
      ),
    );
    return envelope(request, toPublicCompany(company));
  });
  app.post(`${PREFIX}/companies/:id/reject`, async (request) =>
    envelope(
      request,
      toPublicCompany(
        unwrap(
          await rejectCompany(
            deps,
            await actorOf(request),
            idParam(request),
            text(bodyOf(request).reason),
          ),
        ),
      ),
    ),
  );
  app.post(`${PREFIX}/companies/:id/suspend`, async (request) =>
    envelope(
      request,
      toPublicCompany(
        unwrap(
          await suspendCompany(
            deps,
            await actorOf(request),
            idParam(request),
            text(bodyOf(request).reason),
          ),
        ),
      ),
    ),
  );
  app.post(`${PREFIX}/companies/:id/reactivate`, async (request) =>
    envelope(
      request,
      toPublicCompany(
        unwrap(await reactivateCompany(deps, await actorOf(request), idParam(request))),
      ),
    ),
  );
  app.put(`${PREFIX}/companies/:id/cap`, async (request) =>
    envelope(
      request,
      toPublicCompany(
        unwrap(
          await setCap(
            deps,
            await actorOf(request),
            idParam(request),
            limitsOf(bodyOf(request).cap),
          ),
        ),
      ),
    ),
  );
  app.get(`${PREFIX}/log`, async (request) =>
    envelope(request, unwrap(await listLog(deps, await actorOf(request))).map(toPublicLog)),
  );

  /*
   * What happens to each person talking to a bot, by access: the platform team sees every company,
   * a company (its console users or its own API key) only itself. A company's backend filters by
   * `end_user_id` to show a person their own events.
   */
  app.get(`${PREFIX}/activity`, async (request) => {
    const q = (request.query ?? {}) as Record<string, unknown>;
    const one = (name: string): string | undefined => optional(q[name], name, "string");
    const many = (name: string): string[] =>
      (one(name) ?? "")
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part !== "");
    const companyId = one("company_id");
    const endUserId = one("end_user_id");
    const conversationId = one("conversation_id");
    const page = q["page"] === undefined ? 1 : Number(one("page"));
    const perPage = q["per_page"] === undefined ? 20 : Number(one("per_page"));

    const result = unwrap(
      await listClientActivity(deps, await companyActorOf(request), {
        ...(companyId === undefined ? {} : { companyId }),
        ...(endUserId === undefined ? {} : { endUserId }),
        ...(conversationId === undefined ? {} : { conversationId }),
        kinds: many("kind"),
        severities: many("severity"),
        page,
        perPage,
      }),
    );
    const totalPages = Math.ceil(result.total / perPage);
    return {
      data: result.lines.map(toPublicClientEvent),
      meta: {
        request_id: request.requestId,
        pagination: {
          page,
          per_page: perPage,
          total: result.total,
          total_pages: totalPages,
          has_more: page < totalPages,
        },
      },
    };
  });

  /* the signed-in company */
  app.get(`${PREFIX}/company`, async (request) =>
    envelope(request, toPublicCompany(unwrap(await getOwnCompany(deps, await actorOf(request))))),
  );
  app.post(`${PREFIX}/company/acknowledge`, async (request) =>
    envelope(
      request,
      toPublicCompany(unwrap(await acknowledgeNotice(deps, await actorOf(request)))),
    ),
  );
  app.post(`${PREFIX}/company/resubmit`, async (request) =>
    envelope(request, toPublicCompany(unwrap(await resubmitCompany(deps, await actorOf(request))))),
  );
  app.put(`${PREFIX}/company/rules`, async (request) => {
    const b = bodyOf(request);
    const company = unwrap(
      await saveRules(deps, await actorOf(request), {
        rules: rulesOf(b.rules),
        limits: limitsOf(b.limits),
      }),
    );
    return envelope(request, toPublicCompany(company));
  });
  /** How the company gives the assistant its tools: `api` (skills by hand) or `mcp`. */
  app.put(`${PREFIX}/company/skill-source`, async (request) => {
    const source = bodyOf(request).skill_source;
    const company = unwrap(await setSkillSource(deps, await actorOf(request), source));
    return envelope(request, toPublicCompany(company));
  });
  /**
   * The signed-in company's embed configuration (ADR 0011): where its chat may be shown, and how it
   * looks. Console users only: the list of origins is a security setting, not for an API key.
   */
  app.get(`${PREFIX}/company/embed`, async (request) =>
    envelope(
      request,
      toPublicEmbedConfig(unwrap(await getEmbedConfig(deps, await actorOf(request)))),
    ),
  );
  app.put(`${PREFIX}/company/embed`, async (request) => {
    const b = bodyOf(request);
    const config = unwrap(
      await saveEmbedConfig(deps, await actorOf(request), {
        theme: b.theme,
        greeting: b.greeting,
        allowedOrigins: b.allowed_origins,
      }),
    );
    return envelope(request, toPublicEmbedConfig(config));
  });
  /**
   * What the chat's iframe page needs to frame itself (its `frame-ancestors`). Read by the front's
   * server with the console's shared key, before any person is known; not for a company's key.
   */
  app.get(`${PREFIX}/embed/companies/:id`, async (request) => {
    consoleOnly(request);
    const companyId = idParam(request);
    const config = unwrap(await embedConfigOfCompany(deps, companyId));
    const appearance = unwrap(await embedAppearanceOfCompany(deps, companyId));
    return envelope(request, toPublicEmbedPage(config, appearance));
  });
  /** The providers and models a company can pick from. Any authenticated caller may read it. */
  app.get(`${PREFIX}/models`, async (request) => {
    const only = (request.query as { provider?: unknown } | undefined)?.provider;
    const providers = unwrap(
      await listProviders(deps, typeof only === "string" ? only : undefined),
    );
    return envelope(
      request,
      providers.map((p) => ({
        provider: p.provider,
        label: p.label,
        supported: p.supported,
        models: p.models.map((id) => ({ id })),
      })),
    );
  });
  /** The connected provider: provider, model and last four characters, never the key. */
  app.get(`${PREFIX}/company/byok`, async (request) => {
    const company = unwrap(await getOwnCompany(deps, await companyActorOf(request)));
    return envelope(request, toPublicCompany(company).byok);
  });
  app.put(`${PREFIX}/company/byok`, async (request) => {
    const b = bodyOf(request);
    const company = unwrap(
      await saveByok(deps, await companyActorOf(request), {
        provider: text(b.provider) as never,
        model: text(b.model),
        secret: text(b.secret),
      }),
    );
    return envelope(request, toPublicCompany(company));
  });
  /**
   * One small real call to the provider, to check the configuration answers. With a body
   * `{ provider, model, secret }` it tests that key without saving it; without one, the stored key.
   */
  app.post(`${PREFIX}/company/byok/test`, async (request) => {
    const b = bodyOf(request);
    const candidate =
      b.provider === undefined && b.model === undefined && b.secret === undefined
        ? undefined
        : { provider: text(b.provider), model: text(b.model), secret: text(b.secret) };
    const report = unwrap(await testByok(deps, await companyActorOf(request), candidate));
    return envelope(request, {
      ok: report.ok,
      provider: report.provider,
      model: report.model,
      duration_ms: report.durationMs,
      ...(report.error === undefined ? {} : { error: report.error }),
    });
  });
  /**
   * Which models of a provider this key can really use. A provider may list a model and still
   * refuse it for a given key, so each catalog model is tried with one small call. With `secret`
   * it checks that key without saving it; without one, the stored key.
   */
  app.post(`${PREFIX}/company/byok/models`, async (request) => {
    const b = bodyOf(request);
    const secret = typeof b.secret === "string" ? b.secret : undefined;
    const report = unwrap(
      await checkByokModels(deps, await companyActorOf(request), {
        provider: text(b.provider),
        ...(secret === undefined ? {} : { secret }),
      }),
    );
    return envelope(request, {
      provider: report.provider,
      models: report.models.map((m) => ({
        id: m.id,
        available: m.available,
        source: m.source,
        ...(m.error === undefined ? {} : { error: m.error }),
      })),
    });
  });
  app.delete(`${PREFIX}/company/byok`, async (request) =>
    envelope(
      request,
      toPublicCompany(unwrap(await removeByok(deps, await companyActorOf(request)))),
    ),
  );

  /* the company's apps: each one has its own keys, skills and set-up */
  app.get(`${PREFIX}/apps`, async (request) => {
    const filter = (request.query as { company_id?: string } | undefined)?.company_id;
    const apps = unwrap(
      await listApps(
        deps,
        await actorOf(request),
        filter !== undefined && UUID.test(filter) ? filter : undefined,
      ),
    );
    return envelope(request, apps.map(toPublicApp));
  });
  app.post(`${PREFIX}/apps`, async (request, reply) => {
    const made = unwrap(
      await createApp(deps, await companyActorOf(request), { name: text(bodyOf(request).name) }),
    );
    void reply.code(201);
    return envelope(request, toPublicApp(made));
  });
  app.get(`${PREFIX}/apps/:id`, async (request) =>
    envelope(
      request,
      toPublicApp(unwrap(await getApp(deps, await companyActorOf(request), idParam(request)))),
    ),
  );
  app.patch(`${PREFIX}/apps/:id`, async (request) => {
    const actor = await companyActorOf(request);
    const b = bodyOf(request);
    const name = optional(b.name, "name", "string");
    const changed = unwrap(
      await updateApp(deps, actor, idParam(request), {
        ...(name === undefined ? {} : { name }),
        ...(b.config === undefined ? {} : { config: appConfigOf(b.config) }),
      }),
    );
    return envelope(request, toPublicApp(changed));
  });

  /* platform API keys */
  app.get(`${PREFIX}/keys`, async (request) => {
    const filter = (request.query as { company_id?: string } | undefined)?.company_id;
    const keys = unwrap(
      await listKeys(
        deps,
        await actorOf(request),
        filter !== undefined && UUID.test(filter) ? filter : undefined,
      ),
    );
    const ready = await keysReadyForMcp(deps, keys);
    return envelope(
      request,
      keys.map((k) => toPublicKey(k, ready.has(k.id))),
    );
  });
  app.post(`${PREFIX}/keys`, async (request, reply) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const companyId = actor.role === "company" ? (actor.companyId ?? "") : text(b.company_id);
    const appId = optional(b.app_id, "app_id", "string");
    const created = unwrap(
      await createKey(deps, actor, {
        companyId,
        label: text(b.label),
        ...(appId === undefined ? {} : { appId }),
      }),
    );
    void reply.code(201);
    // The secret is returned here, once. It is not stored and cannot be read again.
    const ready = await keysReadyForMcp(deps, [created.key]);
    return envelope(request, {
      key: toPublicKey(created.key, ready.has(created.key.id)),
      secret: created.secret,
    });
  });
  /* One key for both directions: switch it on or off for the API and for MCP. */
  app.patch(`${PREFIX}/keys/:id`, async (request) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const apiEnabled = optional(b.api_enabled, "api_enabled", "boolean");
    const mcpEnabled = optional(b.mcp_enabled, "mcp_enabled", "boolean");
    const secret = optional(b.secret, "secret", "string");
    const key = unwrap(
      await updateKey(deps, actor, idParam(request), {
        ...(apiEnabled === undefined ? {} : { apiEnabled }),
        ...(mcpEnabled === undefined ? {} : { mcpEnabled }),
        ...(secret === undefined ? {} : { secret }),
      }),
    );
    const ready = await keysReadyForMcp(deps, [key]);
    return envelope(request, toPublicKey(key, ready.has(key.id)));
  });
  app.post(`${PREFIX}/keys/:id/revoke`, async (request) =>
    envelope(
      request,
      toPublicKey(unwrap(await revokeKey(deps, await actorOf(request), idParam(request)))),
    ),
  );

  /* the company's skills: capabilities of its own app that the assistant may call */
  app.get(`${PREFIX}/skills`, async (request) => {
    const appId = (request.query as { app_id?: string } | undefined)?.app_id;
    if (appId !== undefined && !UUID.test(appId))
      throw new ApiError(domainError("RESOURCE_NOT_FOUND", "App not found", "tenant"));
    return envelope(
      request,
      unwrap(await listSkills(deps, await companyActorOf(request), appId)).map(toPublicSkill),
    );
  });
  app.post(`${PREFIX}/skills`, async (request, reply) => {
    const actor = await companyActorOf(request);
    const b = bodyOf(request);
    const timeoutMs = optional(b.timeout_ms, "timeout_ms", "number");
    const idempotent = optional(b.idempotent, "idempotent", "boolean");
    const kind = optional(b.kind, "kind", "string");
    const method = optional(b.method, "method", "string");
    const access = optional(b.access, "access", "string");
    const auth = optional(b.auth, "auth", "string");
    const confirm = optional(b.confirm, "confirm", "boolean");
    const appId = optional(b.app_id, "app_id", "string");
    const rule = optional(b.rule, "rule", "string");
    const created = unwrap(
      await createSkill(deps, actor, {
        ...(appId === undefined ? {} : { appId }),
        ...(rule === undefined ? {} : { rule }),
        slug: text(b.slug),
        description: text(b.description),
        url: text(b.url),
        inputSchema: b.input_schema,
        ...(kind === undefined ? {} : { kind }),
        ...(method === undefined ? {} : { method }),
        ...(access === undefined ? {} : { access }),
        ...(auth === undefined ? {} : { auth }),
        ...(confirm === undefined ? {} : { confirm }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(idempotent === undefined ? {} : { idempotent }),
      }),
    );
    void reply.code(201);
    // The signing secret is returned here, once. Only a sealed copy is stored.
    return envelope(request, {
      skill: toPublicSkill(created.skill),
      secret: created.secret,
      advice: created.advice,
    });
  });
  app.patch(`${PREFIX}/skills/:id`, async (request) => {
    const actor = await companyActorOf(request);
    const id = idParam(request);
    const b = bodyOf(request);
    const description = optional(b.description, "description", "string");
    const url = optional(b.url, "url", "string");
    const timeoutMs = optional(b.timeout_ms, "timeout_ms", "number");
    const idempotent = optional(b.idempotent, "idempotent", "boolean");
    const enabled = optional(b.enabled, "enabled", "boolean");
    const method = optional(b.method, "method", "string");
    const access = optional(b.access, "access", "string");
    const auth = optional(b.auth, "auth", "string");
    const confirm = optional(b.confirm, "confirm", "boolean");
    const rule = optional(b.rule, "rule", "string");
    const updated = unwrap(
      await updateSkill(deps, actor, id, {
        ...(rule === undefined ? {} : { rule }),
        ...(description === undefined ? {} : { description }),
        ...(url === undefined ? {} : { url }),
        ...(method === undefined ? {} : { method }),
        ...(access === undefined ? {} : { access }),
        ...(auth === undefined ? {} : { auth }),
        ...(confirm === undefined ? {} : { confirm }),
        ...(b.input_schema === undefined ? {} : { inputSchema: b.input_schema }),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        ...(idempotent === undefined ? {} : { idempotent }),
        ...(enabled === undefined ? {} : { enabled }),
      }),
    );
    return envelope(request, { skill: toPublicSkill(updated.skill), advice: updated.advice });
  });
  app.delete(`${PREFIX}/skills/:id`, async (request) => {
    const actor = await companyActorOf(request);
    const id = idParam(request);
    unwrap(await deleteSkill(deps, actor, id));
    return envelope(request, { id, deleted: true });
  });
  app.post(`${PREFIX}/skills/:id/rotate-secret`, async (request) => {
    const actor = await companyActorOf(request);
    const rotated = unwrap(await rotateSkillSecret(deps, actor, idParam(request)));
    return envelope(request, { skill: toPublicSkill(rotated.skill), secret: rotated.secret });
  });
  /* the company's MCP servers: each one's tools become skills, off until approved */
  const mcpResult = (r: McpServerResult) => ({
    server: toPublicMcpServer(r.server),
    sync: r.sync,
  });
  /** A token is a string, or `null` to stop sending one. */
  const keyIdOf = (value: unknown): string | null | undefined => {
    if (value === undefined || value === null) return value;
    if (typeof value === "string" && UUID.test(value)) return value;
    throw new ApiError(
      domainError("VALIDATION_FAILED", "api_key_id must be a key id or null", "tenant", {
        fields: ["api_key_id"],
      }),
    );
  };
  const tokenOf = (value: unknown): string | null | undefined => {
    if (value === undefined || value === null || typeof value === "string") return value;
    throw new ApiError(
      domainError("VALIDATION_FAILED", "token must be a string or null", "tenant", {
        fields: ["token"],
      }),
    );
  };
  app.get(`${PREFIX}/mcp-servers`, async (request) =>
    envelope(
      request,
      unwrap(await listMcpServers(deps, await companyActorOf(request))).map(toPublicMcpServer),
    ),
  );
  app.post(`${PREFIX}/mcp-servers`, async (request, reply) => {
    const actor = await companyActorOf(request);
    const b = bodyOf(request);
    const token = tokenOf(b.token);
    const apiKeyId = keyIdOf(b.api_key_id);
    const made = unwrap(
      await connectMcpServer(deps, actor, {
        slug: text(b.slug),
        url: text(b.url),
        ...(token === undefined ? {} : { token }),
        ...(apiKeyId === undefined ? {} : { apiKeyId }),
      }),
    );
    void reply.code(201);
    return envelope(request, mcpResult(made));
  });
  app.patch(`${PREFIX}/mcp-servers/:id`, async (request) => {
    const actor = await companyActorOf(request);
    const b = bodyOf(request);
    const url = optional(b.url, "url", "string");
    const token = tokenOf(b.token);
    const apiKeyId = keyIdOf(b.api_key_id);
    const updated = unwrap(
      await updateMcpServer(deps, actor, idParam(request), {
        ...(url === undefined ? {} : { url }),
        ...(token === undefined ? {} : { token }),
        ...(apiKeyId === undefined ? {} : { apiKeyId }),
      }),
    );
    return envelope(request, mcpResult(updated));
  });
  app.post(`${PREFIX}/mcp-servers/:id/sync`, async (request) => {
    const actor = await companyActorOf(request);
    return envelope(request, mcpResult(unwrap(await syncMcpServer(deps, actor, idParam(request)))));
  });
  app.delete(`${PREFIX}/mcp-servers/:id`, async (request) => {
    const actor = await companyActorOf(request);
    const id = idParam(request);
    unwrap(await deleteMcpServer(deps, actor, id));
    return envelope(request, { id, deleted: true });
  });

  app.post(`${PREFIX}/skills/:id/test`, async (request) => {
    const actor = await companyActorOf(request);
    const report = unwrap(
      await testSkill(deps, actor, idParam(request), bodyOf(request).arguments),
    );
    return envelope(request, {
      ok: report.ok,
      status: report.status,
      duration_ms: report.durationMs,
      message: report.message,
    });
  });
}
