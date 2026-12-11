import {
  acknowledgeNotice,
  approveCompany,
  changeOwnPassword,
  createSkill,
  createStaff,
  createKey,
  deleteSkill,
  getCompany,
  getOwnCompany,
  getSettings,
  listCompanies,
  listKeys,
  listLog,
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
  saveRules,
  saveSettings,
  setCap,
  setUserDisabled,
  suspendCompany,
  testSkill,
  updateSkill,
  type Actor,
  type ConsoleDeps,
} from "@chatbot/application";
import { domainError, type DomainError, type Result } from "@chatbot/domain";
import type { FastifyInstance, FastifyRequest } from "fastify";

import { ApiError } from "./http/errors";
import {
  toPublicCompany,
  toPublicKey,
  toPublicLog,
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
  readonly kind?: unknown;
  readonly method?: unknown;
  readonly access?: unknown;
  readonly auth?: unknown;
  readonly confirm?: unknown;
  readonly input_schema?: unknown;
  readonly timeout_ms?: unknown;
  readonly idempotent?: unknown;
  readonly enabled?: unknown;
  readonly arguments?: unknown;
}

const bodyOf = (request: FastifyRequest): Body => {
  const body = request.body;
  return typeof body === "object" && body !== null && !Array.isArray(body) ? body : {};
};
const text = (value: unknown): string => (typeof value === "string" ? value : "");
/** A field that may be left out: `undefined` when it is, and something the use case will refuse when it is not text. */
const optText = (value: unknown): string | undefined =>
  value === undefined ? undefined : text(value);
const optBool = (value: unknown): boolean | undefined =>
  typeof value === "boolean" ? value : undefined;
const optNumber = (value: unknown): number | undefined =>
  value === undefined ? undefined : typeof value === "number" ? value : Number.NaN;
/** Spreads a field into an object only when it was sent. */
const sent = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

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
  app.put(`${PREFIX}/company/byok`, async (request) => {
    const b = bodyOf(request);
    const company = unwrap(
      await saveByok(deps, await actorOf(request), {
        provider: text(b.provider) as never,
        model: text(b.model),
        secret: text(b.secret),
      }),
    );
    return envelope(request, toPublicCompany(company));
  });
  app.delete(`${PREFIX}/company/byok`, async (request) =>
    envelope(request, toPublicCompany(unwrap(await removeByok(deps, await actorOf(request))))),
  );

  /* the company's skills */
  app.get(`${PREFIX}/company/skills`, async (request) =>
    envelope(request, unwrap(await listSkills(deps, await actorOf(request))).map(toPublicSkill)),
  );
  app.post(`${PREFIX}/company/skills`, async (request, reply) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const created = unwrap(
      await createSkill(deps, actor, {
        slug: text(b.slug),
        description: text(b.description),
        url: text(b.url),
        inputSchema: b.input_schema,
        ...sent("kind", optText(b.kind)),
        ...sent("method", optText(b.method)),
        ...sent("access", optText(b.access)),
        ...sent("auth", optText(b.auth)),
        ...sent("confirm", optBool(b.confirm)),
        ...sent("timeoutMs", optNumber(b.timeout_ms)),
        ...sent("idempotent", optBool(b.idempotent)),
      }),
    );
    void reply.code(201);
    // The signing secret is returned here, once. Only its sealed form is stored.
    return envelope(request, {
      skill: toPublicSkill(created.skill),
      secret: created.secret,
      advice: created.advice,
    });
  });
  app.put(`${PREFIX}/company/skills/:id`, async (request) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const updated = unwrap(
      await updateSkill(deps, actor, idParam(request), {
        ...sent("description", optText(b.description)),
        ...sent("url", optText(b.url)),
        ...sent("method", optText(b.method)),
        ...sent("access", optText(b.access)),
        ...sent("auth", optText(b.auth)),
        ...sent("confirm", optBool(b.confirm)),
        ...(b.input_schema === undefined ? {} : { inputSchema: b.input_schema }),
        ...sent("timeoutMs", optNumber(b.timeout_ms)),
        ...sent("idempotent", optBool(b.idempotent)),
        ...sent("enabled", optBool(b.enabled)),
      }),
    );
    return envelope(request, { skill: toPublicSkill(updated.skill), advice: updated.advice });
  });
  app.post(`${PREFIX}/company/skills/:id/rotate-secret`, async (request) => {
    const rotated = unwrap(await rotateSkillSecret(deps, await actorOf(request), idParam(request)));
    return envelope(request, { skill: toPublicSkill(rotated.skill), secret: rotated.secret });
  });
  app.post(`${PREFIX}/company/skills/:id/test`, async (request) => {
    const report = unwrap(
      await testSkill(
        deps,
        await actorOf(request),
        idParam(request),
        bodyOf(request).arguments ?? {},
      ),
    );
    return envelope(request, {
      ok: report.ok,
      status: report.status,
      duration_ms: report.durationMs,
      message: report.message,
    });
  });
  app.delete(`${PREFIX}/company/skills/:id`, async (request) => {
    unwrap(await deleteSkill(deps, await actorOf(request), idParam(request)));
    return envelope(request, { deleted: true });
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
    return envelope(request, keys.map(toPublicKey));
  });
  app.post(`${PREFIX}/keys`, async (request, reply) => {
    const actor = await actorOf(request);
    const b = bodyOf(request);
    const companyId = actor.role === "company" ? (actor.companyId ?? "") : text(b.company_id);
    const created = unwrap(await createKey(deps, actor, { companyId, label: text(b.label) }));
    void reply.code(201);
    // The secret is returned here, once. It is not stored and cannot be read again.
    return envelope(request, { key: toPublicKey(created.key), secret: created.secret });
  });
  app.post(`${PREFIX}/keys/:id/revoke`, async (request) =>
    envelope(
      request,
      toPublicKey(unwrap(await revokeKey(deps, await actorOf(request), idParam(request)))),
    ),
  );
}
