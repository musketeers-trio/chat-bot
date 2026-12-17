import {
  domainError,
  err,
  ok,
  type DomainError,
  type JsonObject,
  type Result,
} from "@chatbot/domain";
import type {
  ApiKeyRecord,
  ByokSummary,
  CompanyRecord,
  Limits,
  LogRecord,
  ProviderName,
  Rules,
  SkillSource,
} from "@chatbot/ports";

import { appOf } from "./apps";
import { invalid, notFound, ownCompany, reachableCompany, requireSuper } from "./guards";
import { relinkKeyServers } from "./mcp-servers";
import { isKnownProvider, providerCatalog } from "./providers";
import type { Actor, ConsoleDeps, Outcome } from "./types";

const MAX_REASON = 300;
const MAX_LABEL = 60;
const MAX_EXTRA = 1_000;
const MAX_MODEL = 80;
const LOG_LIMIT = 60;

const clamp = (limits: Limits, cap: Limits): Limits => ({
  rpm: Math.min(limits.rpm, cap.rpm),
  monthlyTokens: Math.min(limits.monthlyTokens, cap.monthlyTokens),
});

const validLimits = (value: Limits): boolean =>
  Number.isInteger(value.rpm) &&
  Number.isInteger(value.monthlyTokens) &&
  value.rpm > 0 &&
  value.monthlyTokens > 0 &&
  value.rpm <= 1_000_000 &&
  value.monthlyTokens <= 1_000_000_000_000;

async function note(deps: ConsoleDeps, text: string): Promise<void> {
  // User-facing text for the platform team's console.
  await deps.store.appendLog({ id: deps.ids.next(), at: deps.clock.now(), text });
}

/* ---------- reads ---------- */

export async function listCompanies(
  deps: ConsoleDeps,
  actor: Actor,
): Outcome<readonly CompanyRecord[]> {
  const allowed = requireSuper(actor);
  return allowed.ok ? ok(await deps.store.listCompanies()) : allowed;
}

export async function getCompany(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
): Outcome<CompanyRecord> {
  return reachableCompany(deps.store, actor, companyId);
}

export async function getOwnCompany(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  return ownCompany(deps.store, actor);
}

export async function listLog(deps: ConsoleDeps, actor: Actor): Outcome<readonly LogRecord[]> {
  const allowed = requireSuper(actor);
  return allowed.ok ? ok(await deps.store.listLog(LOG_LIMIT)) : allowed;
}

/* ---------- platform team decisions ---------- */

async function decide(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
  apply: (company: CompanyRecord, now: number) => Result<CompanyRecord, DomainError>,
  logText: (company: CompanyRecord) => string,
): Outcome<CompanyRecord> {
  const allowed = requireSuper(actor);
  if (!allowed.ok) return allowed;
  const company = await deps.store.getCompany(companyId);
  if (company === undefined) return err(notFound("Company"));
  const next = apply(company, deps.clock.now());
  if (!next.ok) return next;
  await deps.store.saveCompany(next.value);
  await note(deps, logText(company));
  return next;
}

const without = <T extends object, K extends keyof T>(value: T, ...keys: K[]): Omit<T, K> => {
  const copy = { ...value };
  for (const key of keys) Reflect.deleteProperty(copy, key);
  return copy;
};

/** `cap` optionally sets the usage ceiling at approval; limits are clamped under it. */
export function approveCompany(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
  options: { readonly cap?: Limits } = {},
): Outcome<CompanyRecord> {
  if (options.cap !== undefined && !validLimits(options.cap)) {
    return Promise.resolve(err(invalid("The cap needs positive whole numbers", "cap")));
  }
  return decide(
    deps,
    actor,
    companyId,
    (company, now) => {
      const cap = options.cap ?? company.cap;
      return ok({
        ...without(company, "reason"),
        status: "approved",
        decidedAt: now,
        notice: "approved",
        cap,
        limits: clamp(company.limits, cap),
      });
    },
    (c) => `Aprobaste a ${c.name}`,
  );
}

function withReason(reason: string): Result<string, DomainError> {
  const value = reason.trim();
  return value.length > MAX_REASON ? err(invalid("The reason is too long", "reason")) : ok(value);
}

export function rejectCompany(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
  reason: string,
): Outcome<CompanyRecord> {
  const text = withReason(reason);
  if (!text.ok) return Promise.resolve(text);
  return decide(
    deps,
    actor,
    companyId,
    (company, now) => ok({ ...company, status: "rejected", decidedAt: now, reason: text.value }),
    (c) => `Rechazaste a ${c.name}`,
  );
}

export function suspendCompany(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
  reason: string,
): Outcome<CompanyRecord> {
  const text = withReason(reason);
  if (!text.ok) return Promise.resolve(text);
  return decide(
    deps,
    actor,
    companyId,
    (company, now) => ok({ ...company, status: "suspended", decidedAt: now, reason: text.value }),
    (c) => `Suspendiste a ${c.name}`,
  );
}

export function reactivateCompany(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
): Outcome<CompanyRecord> {
  return decide(
    deps,
    actor,
    companyId,
    (company, now) =>
      ok({
        ...without(company, "reason"),
        status: "approved",
        decidedAt: now,
        notice: "reactivated",
      }),
    (c) => `Reactivaste a ${c.name}`,
  );
}

export function setCap(
  deps: ConsoleDeps,
  actor: Actor,
  companyId: string,
  cap: Limits,
): Outcome<CompanyRecord> {
  if (!validLimits(cap))
    return Promise.resolve(err(invalid("The cap needs positive whole numbers", "cap")));
  return decide(
    deps,
    actor,
    companyId,
    (company) => ok({ ...company, cap, limits: clamp(company.limits, cap) }),
    (c) => `Cambiaste el tope de ${c.name}`,
  );
}

/* ---------- company actions ---------- */

async function ownApproved(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return company.value.status === "approved"
    ? company
    : err(invalid("The company is not active", "company"));
}

export async function acknowledgeNotice(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  const next = without(company.value, "notice");
  await deps.store.saveCompany(next);
  return ok(next);
}

/** A rejected company fixes its data and asks again. Only a rejected one can. */
export async function resubmitCompany(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  if (company.value.status !== "rejected")
    return err(invalid("Only a rejected company can ask again", "status"));
  const next: CompanyRecord = {
    ...without(company.value, "reason", "decidedAt"),
    status: "pending",
  };
  await deps.store.saveCompany(next);
  await note(deps, `${company.value.name} pidió revisión otra vez`);
  return ok(next);
}

export async function saveRules(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly rules: Rules; readonly limits: Limits },
): Outcome<CompanyRecord> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  const { rules, limits } = input;
  if (typeof rules.extra !== "string" || rules.extra.length > MAX_EXTRA)
    return err(invalid("The extra rules are too long", "rules.extra"));
  const flags = [rules.onlyMyBusiness, rules.noPrices, rules.handoff, rules.hidePersonalData];
  if (!flags.every((flag) => typeof flag === "boolean"))
    return err(invalid("The rules are not valid", "rules"));
  if (!validLimits(limits)) return err(invalid("The limits need positive whole numbers", "limits"));
  // A company can only restrict: its limits never exceed the ceiling the platform set.
  const next: CompanyRecord = { ...company.value, rules, limits: clamp(limits, company.value.cap) };
  await deps.store.saveCompany(next);
  await note(deps, `${company.value.name} actualizó sus reglas y límites`);
  return ok(next);
}

/**
 * Chooses how the company gives the assistant its tools: skills made by hand (`api`) or the tools
 * of its MCP servers (`mcp`). Switching is refused while tools of the other way are still there,
 * so the company never ends up with both.
 */
export async function setSkillSource(
  deps: ConsoleDeps,
  actor: Actor,
  choice: unknown,
): Outcome<CompanyRecord> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  if (choice !== "api" && choice !== "mcp") {
    return err(invalid("Choose api or mcp", "skill_source"));
  }
  const source: SkillSource = choice;
  if ((company.value.skillSource ?? "api") === source) return ok(company.value);
  const id = company.value.id;
  if (source === "mcp") {
    const handMade = (await deps.skills?.registry.list(id))?.filter((s) => s.kind !== "mcp") ?? [];
    if (handMade.length > 0) {
      return err(invalid("Delete your API skills before switching to MCP", "skill_source"));
    }
  } else if (((await deps.skills?.mcpServers?.list(id)) ?? []).length > 0) {
    return err(invalid("Remove your MCP servers before switching to the API", "skill_source"));
  }
  const next: CompanyRecord = { ...company.value, skillSource: source };
  await deps.store.saveCompany(next);
  await note(
    deps,
    `${company.value.name} ahora da sus herramientas por ${source === "mcp" ? "MCP" : "API"}`,
  );
  return ok(next);
}

/**
 * Records which provider the company uses and keeps its key, encrypted (AES-256-GCM, bound to the
 * company), in the database. Only the last four characters and the provider are ever shown back.
 * Without a configured secrets key the request is refused: the key is never stored in the clear.
 */
export async function saveByok(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly provider: ProviderName; readonly model: string; readonly secret: string },
): Outcome<CompanyRecord> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  const secret = input.secret.trim();
  if (!isKnownProvider(await providerCatalog(deps), input.provider)) {
    return err(invalid("Unknown provider", "provider"));
  }
  if (input.model.length === 0 || input.model.length > MAX_MODEL)
    return err(invalid("The model is not valid", "model"));
  if (secret.length < 8 || secret.length > 400)
    return err(invalid("The key is not valid", "secret"));
  if (deps.secrets === undefined) {
    return err(
      domainError("INTERNAL_ERROR", "Secret storage is not configured on the server", "platform"),
    );
  }
  const byok: ByokSummary = {
    provider: input.provider,
    model: input.model,
    last4: secret.slice(-4),
    updatedAt: deps.clock.now(),
  };
  // The key first: if the summary then fails, the company just keeps showing its old provider.
  await deps.store.saveByokSecret(company.value.id, deps.secrets.seal(secret, company.value.id));
  const next: CompanyRecord = { ...company.value, byok };
  await deps.store.saveCompany(next);
  await note(deps, `${company.value.name} conectó su proveedor de IA`);
  return ok(next);
}

export async function removeByok(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  const next: CompanyRecord = { ...company.value, byok: null };
  await deps.store.saveByokSecret(company.value.id, null);
  await deps.store.saveCompany(next);
  await note(deps, `${company.value.name} quitó su proveedor de IA`);
  return ok(next);
}

/* ---------- platform API keys (both roles) ---------- */

export async function listKeys(
  deps: ConsoleDeps,
  actor: Actor,
  companyId?: string,
): Outcome<readonly ApiKeyRecord[]> {
  if (actor.role === "super") return ok(await deps.store.listKeys(companyId));
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return ok(await deps.store.listKeys(company.value.id));
}

/** Returns the secret once; only its hash is stored. */
export async function createKey(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly companyId: string; readonly label: string; readonly appId?: string },
): Outcome<{ readonly key: ApiKeyRecord; readonly secret: string }> {
  const company = await reachableCompany(deps.store, actor, input.companyId);
  if (!company.ok) return company;
  if (company.value.status !== "approved")
    return err(invalid("The company is not active", "company"));
  if (input.appId !== undefined) {
    const app = await appOf(deps, company.value.id, input.appId);
    if (!app.ok) return app;
  }
  const label = input.label.trim() || "Sin nombre";
  if (label.length > MAX_LABEL) return err(invalid("The label is too long", "label"));
  const minted = deps.minter.mint();
  const key: ApiKeyRecord = {
    id: deps.ids.next(),
    companyId: company.value.id,
    label,
    prefix: minted.prefix,
    last4: minted.last4,
    keyHash: minted.keyHash,
    createdAt: deps.clock.now(),
    createdBy: actor.role,
    apiEnabled: true,
    mcpEnabled: false,
    ...(input.appId === undefined ? {} : { appId: input.appId }),
  };
  await deps.store.saveKey(key);
  // A sealed copy, so the same key can later be sent to the company's MCP servers.
  if (deps.secrets !== undefined) {
    await deps.store.saveKeySecret(key.id, deps.secrets.seal(minted.secret, key.id));
  }
  const who = actor.role === "super" ? "Emitiste" : `${company.value.name} creó`;
  await note(deps, `${who} la key "${label}" para ${company.value.name}`);
  return ok({ key, secret: minted.secret });
}

export async function revokeKey(
  deps: ConsoleDeps,
  actor: Actor,
  keyId: string,
): Outcome<ApiKeyRecord> {
  const key = await deps.store.getKey(keyId);
  if (key === undefined) return err(notFound("Key"));
  const company = await reachableCompany(deps.store, actor, key.companyId);
  if (!company.ok) return err(notFound("Key"));
  if (key.revokedAt !== undefined) return ok(key);
  const next: ApiKeyRecord = { ...key, revokedAt: deps.clock.now() };
  await deps.store.saveKey(next);
  await deps.store.saveKeySecret(key.id, null);
  await relinkKeyServers(deps, company.value, key.id);
  const who = actor.role === "super" ? "Revocaste" : `${company.value.name} revocó`;
  await note(deps, `${who} la key "${key.label}" de ${company.value.name}`);
  return ok(next);
}

/** The ids of the keys whose sealed copy is kept, so they can be switched on for MCP at once. */
export async function keysReadyForMcp(
  deps: ConsoleDeps,
  keys: readonly ApiKeyRecord[],
): Promise<ReadonlySet<string>> {
  const ready = new Set<string>();
  for (const key of keys) {
    if (key.revokedAt === undefined && (await deps.store.getKeySecret(key.id)) !== undefined) {
      ready.add(key.id);
    }
  }
  return ready;
}

export interface KeyChanges {
  /** The company's systems may call the API with it. */
  readonly apiEnabled?: boolean;
  /** The platform may send it as the token to the company's MCP servers linked to it. */
  readonly mcpEnabled?: boolean;
  /**
   * The key itself, pasted once for a key made before copies were kept, so it can be used for
   * MCP. It must be this exact key.
   */
  readonly secret?: string;
}

/** Switches a key on or off for the API and for MCP. A revoked key cannot change. */
export async function updateKey(
  deps: ConsoleDeps,
  actor: Actor,
  keyId: string,
  changes: KeyChanges,
): Outcome<ApiKeyRecord> {
  const key = await deps.store.getKey(keyId);
  if (key === undefined) return err(notFound("Key"));
  const company = await reachableCompany(deps.store, actor, key.companyId);
  if (!company.ok) return err(notFound("Key"));
  if (key.revokedAt !== undefined) return err(invalid("The key is revoked", "key"));
  if (changes.secret !== undefined) {
    if (deps.secrets === undefined) {
      return err(domainError("INTERNAL_ERROR", "Secret storage is not configured", "platform"));
    }
    if (deps.minter.hash(changes.secret.trim()) !== key.keyHash) {
      return err(invalid("That is not this key", "secret"));
    }
    await deps.store.saveKeySecret(key.id, deps.secrets.seal(changes.secret.trim(), key.id));
  }
  if (changes.mcpEnabled === true && (await deps.store.getKeySecret(key.id)) === undefined) {
    return err(invalid("Paste this key once so it can be sent to your MCP servers", "secret"));
  }
  const next: ApiKeyRecord = {
    ...key,
    apiEnabled: changes.apiEnabled ?? key.apiEnabled ?? true,
    mcpEnabled: changes.mcpEnabled ?? key.mcpEnabled ?? false,
  };
  await deps.store.saveKey(next);
  await relinkKeyServers(deps, company.value, key.id);
  const onOff = (v: boolean) => (v ? "encendida" : "apagada");
  await note(
    deps,
    `${company.value.name} dejó la key "${key.label}" con API ${onOff(next.apiEnabled ?? true)} y MCP ${onOff(next.mcpEnabled ?? false)}`,
  );
  return ok(next);
}

/**
 * The company's provider key in the clear, for the one call that needs it. Never exposed over
 * HTTP and never logged. `undefined` when the company has none or secret storage is off.
 */
export async function readByokSecret(
  deps: ConsoleDeps,
  companyId: string,
): Promise<string | undefined> {
  if (deps.secrets === undefined) return undefined;
  const sealed = await deps.store.getByokSecret(companyId);
  return sealed === undefined ? undefined : deps.secrets.open(sealed, companyId);
}

/** What `testByok` answers: whether a tiny real call to the provider worked. Never the key. */
export interface ByokTestReport {
  readonly ok: boolean;
  readonly provider: ProviderName;
  readonly model: string;
  readonly durationMs: number;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly details?: JsonObject;
  };
}

/**
 * Checks that a provider key, its model and the provider answer together, with one small real
 * call. Without `candidate` it tests what the company has connected; with one it tests that
 * (provider, model and key) **without saving it**, so a key can be checked before it is stored.
 * A failing provider is a report with `ok: false`, not an error: the answer is the point.
 */
export async function testByok(
  deps: ConsoleDeps,
  actor: Actor,
  candidate?: { readonly provider: string; readonly model: string; readonly secret: string },
): Outcome<ByokTestReport> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  if (deps.probe === undefined) {
    return err(
      domainError(
        "INTERNAL_ERROR",
        "The connection test is not configured on the server",
        "platform",
      ),
    );
  }
  const catalog = await providerCatalog(deps);

  let provider: ProviderName;
  let model: string;
  let apiKey: string;
  if (candidate === undefined) {
    const stored = company.value.byok;
    if (stored === null) return err(invalid("No provider is connected", "provider"));
    let secret: string | undefined;
    try {
      secret = await readByokSecret(deps, company.value.id);
    } catch {
      return err(
        domainError("INTERNAL_ERROR", "The stored provider key could not be opened", "platform"),
      );
    }
    if (secret === undefined) {
      return err(invalid("The provider key is not stored: send it again", "secret"));
    }
    ({ provider, model } = stored);
    apiKey = secret;
  } else {
    if (!isKnownProvider(catalog, candidate.provider)) {
      return err(invalid("Unknown provider", "provider"));
    }
    if (candidate.model.length === 0 || candidate.model.length > MAX_MODEL) {
      return err(invalid("The model is not valid", "model"));
    }
    const secret = candidate.secret.trim();
    if (secret.length < 8 || secret.length > 400)
      return err(invalid("The key is not valid", "secret"));
    ({ provider, model } = { provider: candidate.provider, model: candidate.model });
    apiKey = secret;
  }

  if (catalog.find((p) => p.provider === provider)?.supported !== true) {
    return ok({
      ok: false,
      provider,
      model,
      durationMs: 0,
      error: {
        code: "LLM_NOT_CONFIGURED",
        message: `The ${provider} provider is not supported yet, so it was not called`,
      },
    });
  }
  const result = await deps.probe.probe({ provider, model, apiKey });
  return ok(
    result.ok
      ? { ok: true, provider, model, durationMs: result.durationMs }
      : {
          ok: false,
          provider,
          model,
          durationMs: result.durationMs,
          error: {
            code: result.code,
            message: result.message,
            ...(result.details === undefined ? {} : { details: result.details }),
          },
        },
  );
}

/** One model of a provider, and whether a tiny real call with the key worked. */
export interface ModelAvailability {
  readonly id: string;
  /** `null`: the provider lists it for this key but it was not tried (it is not in the catalog). */
  readonly available: boolean | null;
  /** `catalog`: ours, and tried. `provider`: only the provider's own list says so. */
  readonly source: "catalog" | "provider";
  readonly error?: ByokTestReport["error"];
}

export interface ModelsReport {
  readonly provider: ProviderName;
  /** The catalog's models first, in its order, then those only the provider listed. */
  readonly models: readonly ModelAvailability[];
}

/** How many models are tried at once: enough to be quick, few enough to be polite to the provider. */
const MODEL_CHECK_CONCURRENCY = 4;

/**
 * Which of a provider's catalog models a key can really use. A provider may *list* a model and
 * still refuse it for a given key (a retired model, a closed project), so each one is tried with
 * one small real call. With `secret` it checks that key without saving it; without one, the
 * stored key (only for the provider it was saved for).
 */
export async function checkByokModels(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly provider: string; readonly secret?: string },
): Outcome<ModelsReport> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  if (deps.probe === undefined) {
    return err(
      domainError(
        "INTERNAL_ERROR",
        "The connection test is not configured on the server",
        "platform",
      ),
    );
  }
  const catalog = await providerCatalog(deps);
  if (!isKnownProvider(catalog, input.provider))
    return err(invalid("Unknown provider", "provider"));
  const provider = input.provider;

  let apiKey: string;
  if (input.secret !== undefined) {
    apiKey = input.secret.trim();
    if (apiKey.length < 8 || apiKey.length > 400)
      return err(invalid("The key is not valid", "secret"));
  } else {
    if (company.value.byok?.provider !== provider) {
      return err(invalid("No key is stored for that provider: send it", "provider"));
    }
    let stored: string | undefined;
    try {
      stored = await readByokSecret(deps, company.value.id);
    } catch {
      return err(
        domainError("INTERNAL_ERROR", "The stored provider key could not be opened", "platform"),
      );
    }
    if (stored === undefined)
      return err(invalid("The provider key is not stored: send it again", "secret"));
    apiKey = stored;
  }

  const entry = catalog.find((p) => p.provider === provider);
  const probe = deps.probe;
  const models: ModelAvailability[] = [];
  if (entry?.supported !== true) {
    for (const id of entry?.models ?? []) {
      models.push({
        id,
        available: false,
        source: "catalog",
        error: {
          code: "LLM_NOT_CONFIGURED",
          message: `The ${provider} provider is not supported yet, so it was not called`,
        },
      });
    }
    return ok({ provider, models });
  }
  const ids = entry.models;
  const results = new Array<ModelAvailability>(ids.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const at = next;
      next += 1;
      const id = ids[at];
      if (id === undefined) return;
      const result = await probe.probe({ provider, model: id, apiKey });
      results[at] = result.ok
        ? { id, available: true, source: "catalog" }
        : {
            id,
            available: false,
            source: "catalog",
            error: {
              code: result.code,
              message: result.message,
              ...(result.details === undefined ? {} : { details: result.details }),
            },
          };
    }
  };
  const [listing] = await Promise.all([
    probe.listModels({ provider, apiKey }),
    ...Array.from({ length: Math.min(MODEL_CHECK_CONCURRENCY, ids.length) }, worker),
  ]);
  // What the provider lists for this key beyond our catalog. A guide only: it is not tried here.
  const known = new Set(ids);
  const extra: ModelAvailability[] = [];
  if (listing.ok) {
    for (const id of listing.models) {
      if (known.has(id)) continue;
      known.add(id);
      extra.push({ id, available: null, source: "provider" });
    }
  }
  return ok({ provider, models: [...results, ...extra] });
}
