import { err, ok, type DomainError, type Result } from "@chatbot/domain";
import type { AppConfig, AppRecord, CompanyRecord, Rules } from "@chatbot/ports";

import { invalid, notFound, ownCompany, reachableCompany } from "./guards";
import { isKnownProvider, providerCatalog } from "./providers";
import type { Actor, ConsoleDeps, Outcome } from "./types";

const MAX_NAME = 60;
const MAX_APPS = 20;
const MAX_EXTRA = 1_000;
const MAX_SOURCES = 100;
const MAX_SOURCE_ID = 64;
const MAX_LAYOUT_BYTES = 16_384;
const CONFIG_FIELDS = new Set(["ai", "know", "rules", "skills", "rulesSet", "sources", "layout"]);
const RULE_FLAGS = ["onlyMyBusiness", "noPrices", "handoff", "hidePersonalData"] as const;

async function note(deps: ConsoleDeps, text: string): Promise<void> {
  // User-facing text for the platform team's console.
  await deps.store.appendLog({ id: deps.ids.next(), at: deps.clock.now(), text });
}

async function ownApproved(deps: ConsoleDeps, actor: Actor): Outcome<CompanyRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return company.value.status === "approved"
    ? company
    : err(invalid("The company is not active", "company"));
}

function nameOf(raw: string): Result<string, DomainError> {
  const name = raw.trim();
  if (name.length === 0 || name.length > MAX_NAME)
    return err(invalid(`The name needs 1 to ${String(MAX_NAME)} characters`, "name"));
  return ok(name);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function validRules(value: unknown): value is Rules {
  if (!isObject(value)) return false;
  if (Object.keys(value).length !== RULE_FLAGS.length + 1) return false;
  return (
    RULE_FLAGS.every((flag) => typeof value[flag] === "boolean") &&
    typeof value["extra"] === "string" &&
    value["extra"].length <= MAX_EXTRA
  );
}

/** Checks a whole configuration; the field names the first thing that is wrong. */
async function configOf(deps: ConsoleDeps, raw: unknown): Promise<Result<AppConfig, DomainError>> {
  if (!isObject(raw) || Object.keys(raw).some((k) => !CONFIG_FIELDS.has(k)))
    return err(invalid("The configuration is not valid", "config"));
  const { ai, know, rules, skills, rulesSet, sources, layout } = raw;
  if (ai !== undefined && ai !== null) {
    if (typeof ai !== "string" || !isKnownProvider(await providerCatalog(deps), ai))
      return err(invalid("Unknown provider", "config.ai"));
  }
  for (const [field, value] of [
    ["know", know],
    ["rules", rules],
    ["skills", skills],
  ] as const) {
    if (value !== undefined && typeof value !== "boolean")
      return err(invalid("Must be true or false", `config.${field}`));
  }
  if (rulesSet !== undefined && !validRules(rulesSet))
    return err(invalid("The rules are not valid", "config.rulesSet"));
  if (
    sources !== undefined &&
    (!Array.isArray(sources) ||
      sources.length > MAX_SOURCES ||
      !sources.every((s) => typeof s === "string" && s.length > 0 && s.length <= MAX_SOURCE_ID))
  )
    return err(invalid("The knowledge sources are not valid", "config.sources"));
  if (
    layout !== undefined &&
    (!isObject(layout) || JSON.stringify(layout).length > MAX_LAYOUT_BYTES)
  )
    return err(invalid("The canvas layout is not valid", "config.layout"));
  return ok(raw as AppConfig);
}

/** An app of the actor's own company, or 404 (an app of another company does not exist for it). */
export async function appOf(
  deps: ConsoleDeps,
  companyId: string,
  appId: string,
): Outcome<AppRecord> {
  const app = await deps.store.getApp(companyId, appId);
  return app === undefined ? err(notFound("App")) : ok(app);
}

/** The company's apps, newest first. Platform staff name the company. */
export async function listApps(
  deps: ConsoleDeps,
  actor: Actor,
  companyId?: string,
): Outcome<readonly AppRecord[]> {
  const company =
    actor.role === "super" && companyId !== undefined
      ? await reachableCompany(deps.store, actor, companyId)
      : await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return ok(await deps.store.listApps(company.value.id));
}

export async function getApp(deps: ConsoleDeps, actor: Actor, appId: string): Outcome<AppRecord> {
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return appOf(deps, company.value.id, appId);
}

/** A new app with nothing set up yet. Its keys and skills are created inside it afterwards. */
export async function createApp(
  deps: ConsoleDeps,
  actor: Actor,
  input: { readonly name: string },
): Outcome<AppRecord> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  const name = nameOf(input.name);
  if (!name.ok) return name;
  if ((await deps.store.listApps(company.value.id)).length >= MAX_APPS)
    return err(invalid(`A company can have at most ${String(MAX_APPS)} apps`, "name"));
  const app: AppRecord = {
    id: deps.ids.next(),
    companyId: company.value.id,
    name: name.value,
    createdAt: deps.clock.now(),
    config: {},
  };
  await deps.store.saveApp(app);
  await note(deps, `${company.value.name} creó la app "${app.name}"`);
  return ok(app);
}

/** Renames the app and/or replaces its configuration as a whole. */
export async function updateApp(
  deps: ConsoleDeps,
  actor: Actor,
  appId: string,
  changes: { readonly name?: string; readonly config?: unknown },
): Outcome<AppRecord> {
  const company = await ownApproved(deps, actor);
  if (!company.ok) return company;
  const current = await appOf(deps, company.value.id, appId);
  if (!current.ok) return current;
  let name = current.value.name;
  if (changes.name !== undefined) {
    const checked = nameOf(changes.name);
    if (!checked.ok) return checked;
    name = checked.value;
  }
  let config = current.value.config;
  if (changes.config !== undefined) {
    const checked = await configOf(deps, changes.config);
    if (!checked.ok) return checked;
    config = checked.value;
  }
  const next: AppRecord = { ...current.value, name, config };
  await deps.store.saveApp(next);
  await note(deps, `${company.value.name} actualizó la app "${name}"`);
  return ok(next);
}
