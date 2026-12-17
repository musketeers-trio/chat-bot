import {
  descriptionAdvice,
  domainError,
  err,
  isValidSkillSlug,
  argumentProblems,
  ok,
  strictSchemaProblems,
  type DomainError,
  type JsonObject,
  type Result,
} from "@chatbot/domain";
import type {
  SecretBox,
  SkillInvocationResult,
  SkillRecord,
  SkillAccess,
  SkillAuth,
  SkillKind,
  SkillMethod,
} from "@chatbot/ports";

import { appOf } from "./apps";
import { invalid, notFound, ownCompany } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

export type { SkillDeps } from "./types";

const MAX_SKILLS = 50;
const MAX_RULE = 1_000;
const MAX_DESCRIPTION = 2_000;
const MAX_SCHEMA_BYTES = 16_384;
const MAX_URL = 2_048;
const MIN_TIMEOUT = 1_000;
const MAX_TIMEOUT = 30_000;
const DEFAULT_TIMEOUT = 5_000;
const MAX_TEST_ARGUMENTS_BYTES = 16_384;

export interface SkillInput {
  readonly slug: string;
  readonly description: string;
  readonly url: string;
  /** `webhook` (the default) or `http`, a plain call to an API the company already has. */
  readonly kind?: string;
  readonly method?: string;
  readonly access?: string;
  /** `none` (the default) or `user_token`: the call also carries the talking person's credential. */
  readonly auth?: string;
  /** Each call waits for the person's confirmation. Defaults to on for a write. */
  readonly confirm?: boolean;
  readonly inputSchema: unknown;
  readonly timeoutMs?: number;
  readonly idempotent?: boolean;
  /** The app the skill belongs to (never changes afterwards). */
  readonly appId?: string;
  /** The skill's own rule, in the company's words. Empty for none. */
  readonly rule?: string;
}

export interface SkillChanges {
  /** The skill's own rule. Empty removes it. */
  readonly rule?: string;
  readonly description?: string;
  readonly url?: string;
  readonly method?: string;
  readonly access?: string;
  readonly auth?: string;
  /** Each call waits for the person's confirmation. */
  readonly confirm?: boolean;
  readonly inputSchema?: unknown;
  readonly timeoutMs?: number;
  readonly idempotent?: boolean;
  readonly enabled?: boolean;
}

/** A skill with its one-time secret, and advice (never an error) about the description. */
export interface RegisteredSkill {
  readonly skill: SkillRecord;
  /** Shown once. Only its sealed form is stored. */
  readonly secret: string;
  readonly advice: readonly string[];
}

export interface SkillTestReport {
  readonly ok: boolean;
  readonly status: number | null;
  readonly durationMs: number;
  /** The start of what the endpoint answered, or the reason it could not be called. */
  readonly message: string;
}

const note = (deps: ConsoleDeps, text: string): Promise<void> =>
  // User-facing text for the platform team's activity log.
  deps.store.appendLog({ id: deps.ids.next(), at: deps.clock.now(), text });

const unavailable = () =>
  err(domainError("INTERNAL_ERROR", "Skills are not configured on this server", "platform"));

/** The pieces a skill operation needs, or why it cannot run. */
async function context(deps: ConsoleDeps, actor: Actor, opts: { approved: boolean }) {
  if (deps.skills === undefined || deps.secrets === undefined) return unavailable();
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  if (opts.approved && company.value.status !== "approved") {
    return err(invalid("The company is not active", "company"));
  }
  return ok({ company: company.value, skills: deps.skills, secrets: deps.secrets });
}

/**
 * Syntax only: the real check (which addresses the name resolves to) runs on every call, because
 * DNS can change. This just refuses what can never be right, early and with a clear message.
 */
export function urlProblem(value: string, allowLocal: boolean): string | undefined {
  if (value.length === 0 || value.length > MAX_URL) return "The URL is empty or too long";
  if (/\s/.test(value)) return "The URL is not valid";
  const scheme = /^https:\/\//i.test(value)
    ? "https://"
    : allowLocal && /^http:\/\//i.test(value)
      ? "http://"
      : "";
  if (scheme === "") return "The URL must start with https://";
  const authority = value.slice(scheme.length).split(/[/?#]/, 1)[0] ?? "";
  if (authority === "") return "The URL is not valid";
  if (authority.includes("@")) return "The URL must not contain a user or password";
  const host = authority
    .replace(/:\d{1,5}$/, "")
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (host === "") return "The URL is not valid";
  if (allowLocal) return undefined;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return "The URL must point to a public address";
  }
  return undefined;
}

function schemaProblem(schema: unknown): JsonObject | undefined {
  if (JSON.stringify(schema ?? null).length > MAX_SCHEMA_BYTES) {
    return { fields: ["input_schema"], problems: ["The schema is too large"] };
  }
  const problems = strictSchemaProblems(schema);
  return problems.length === 0 ? undefined : { fields: ["input_schema"], problems };
}

const KINDS: readonly string[] = ["webhook", "http"];
const METHODS: readonly string[] = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const ACCESS: readonly string[] = ["read", "write"];
const AUTHS: readonly string[] = ["none", "user_token"];
const PLACEHOLDER = /\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const SCALARS = new Set(["string", "number", "integer", "boolean", "null"]);

const typesOf = (property: unknown): string[] => {
  const type = (property as { type?: unknown } | undefined)?.type;
  if (typeof type === "string") return [type];
  return Array.isArray(type) ? type.filter((t): t is string => typeof t === "string") : [];
};

/** Plain values and lists of them: the only things that fit in a query string. */
function fitsInQuery(property: unknown): boolean {
  const types = typesOf(property);
  if (types.length === 0) return false;
  return types.every((t) => {
    if (SCALARS.has(t)) return true;
    if (t !== "array") return false;
    const items = (property as { items?: unknown }).items;
    const inner = typesOf(items);
    return inner.length > 0 && inner.every((i) => SCALARS.has(i));
  });
}

/**
 * Rules that tie the pieces of a call together, checked on the final values (so an update is
 * checked as a whole): the kind, the method, `{name}` in the URL and what a query can carry.
 */
function callProblem(call: {
  kind: string;
  method: string;
  access: string;
  auth: string;
  confirm: boolean;
  url: string;
  inputSchema: unknown;
}) {
  if (call.kind === "mcp") {
    // Its call shape comes from the server; only the company's own choices are checked.
    return ACCESS.includes(call.access)
      ? undefined
      : invalid("The access must be read or write", "access");
  }
  if (!KINDS.includes(call.kind)) return invalid("The kind must be webhook or http", "kind");
  if (!METHODS.includes(call.method)) {
    return invalid("The method must be GET, POST, PUT, PATCH or DELETE", "method");
  }
  if (!ACCESS.includes(call.access)) return invalid("The access must be read or write", "access");
  if (!AUTHS.includes(call.auth)) return invalid("The auth must be none or user_token", "auth");
  if (call.auth === "user_token" && call.kind !== "http") {
    return invalid("Only an http skill can act with the person's credential", "auth");
  }
  if (mustConfirm(call.auth, call.access) && !call.confirm) {
    return invalid(
      "A write that acts with the person's credential must ask them to confirm first",
      "confirm",
    );
  }
  if (call.kind === "webhook") {
    if (call.method !== "POST") return invalid("A webhook skill is always a POST", "method");
    if (/[{}]/.test(call.url)) {
      return invalid("A webhook URL cannot have {placeholders}", "url");
    }
    return undefined;
  }
  const schema = call.inputSchema as { properties?: Record<string, unknown>; required?: unknown };
  const properties = schema.properties ?? {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const names = [...call.url.matchAll(PLACEHOLDER)].map((m) => m[1] ?? "");
  if (/[{}]/.test(call.url.replace(PLACEHOLDER, ""))) {
    return invalid("Each {placeholder} in the URL must be a plain name", "url");
  }
  for (const name of names) {
    if (
      !(name in properties) ||
      !required.includes(name) ||
      typesOf(properties[name]).includes("null")
    ) {
      return invalid(`{${name}} must be an argument the assistant always gives`, "url");
    }
  }
  if (call.method === "GET" || call.method === "DELETE") {
    const problems = Object.entries(properties)
      .filter(([name]) => !names.includes(name))
      .filter(([, property]) => !fitsInQuery(property))
      .map(([name]) => `"${name}" cannot be sent in a query: use plain values or lists of them`);
    if (problems.length > 0) {
      return domainError("VALIDATION_FAILED", "The input schema is not valid", "tenant", {
        fields: ["input_schema"],
        problems,
      });
    }
  }
  return undefined;
}

/** What the company should know about a skill that was accepted. Never an error. */
const adviceFor = (skill: SkillRecord): readonly string[] => descriptionAdvice(skill.description);

/** A write made with the person's own credential can never skip their confirmation. */
const mustConfirm = (auth: string, access: string): boolean =>
  auth === "user_token" && access === "write";

const defaultAccess = (method: string): SkillAccess => (method === "GET" ? "read" : "write");

function checkFields(
  input: {
    description?: string;
    url?: string;
    inputSchema?: unknown;
    timeoutMs?: number;
  },
  allowLocalUrls: boolean,
) {
  if (input.description !== undefined) {
    const text = input.description.trim();
    if (text.length < 10 || text.length > MAX_DESCRIPTION) {
      return invalid(
        `The description needs 10 to ${String(MAX_DESCRIPTION)} characters`,
        "description",
      );
    }
  }
  if (input.url !== undefined) {
    const problem = urlProblem(input.url.trim(), allowLocalUrls);
    if (problem !== undefined) return invalid(problem, "url");
  }
  if (input.inputSchema !== undefined) {
    const details = schemaProblem(input.inputSchema);
    if (details !== undefined) {
      return domainError("VALIDATION_FAILED", "The input schema is not valid", "tenant", details);
    }
  }
  if (input.timeoutMs !== undefined) {
    const t = input.timeoutMs;
    if (!Number.isInteger(t) || t < MIN_TIMEOUT || t > MAX_TIMEOUT) {
      return invalid(
        `The timeout must be ${String(MIN_TIMEOUT)} to ${String(MAX_TIMEOUT)} ms`,
        "timeout_ms",
      );
    }
  }
  return undefined;
}

/** By slug. With `appId`, only that app's skills (404 for an app of another company). */
export async function listSkills(
  deps: ConsoleDeps,
  actor: Actor,
  appId?: string,
): Outcome<readonly SkillRecord[]> {
  if (deps.skills === undefined) return unavailable();
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  const all = await deps.skills.registry.list(company.value.id);
  if (appId === undefined) return ok(all);
  const app = await appOf(deps, company.value.id, appId);
  if (!app.ok) return app;
  return ok(all.filter((s) => s.appId === appId));
}

/** The record without its rule (records are readonly, so the field cannot be deleted in place). */
const withoutRule = (skill: SkillRecord): SkillRecord =>
  Object.fromEntries(Object.entries(skill).filter(([name]) => name !== "rule")) as SkillRecord;

/** Trimmed; `undefined` when empty, so an empty rule is no rule. */
function ruleOf(raw: string | undefined): Result<string | undefined, DomainError> {
  if (raw === undefined) return ok(undefined);
  const rule = raw.trim();
  if (rule.length > MAX_RULE) return err(invalid("The rule is too long", "rule"));
  return ok(rule === "" ? undefined : rule);
}

export async function createSkill(
  deps: ConsoleDeps,
  actor: Actor,
  input: SkillInput,
): Outcome<RegisteredSkill> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  if (ctx.value.company.skillSource === "mcp") {
    return err(
      invalid(
        "This company gives its tools through MCP. Switch to the API to make skills by hand",
        "skill_source",
      ),
    );
  }
  const slug = input.slug.trim();
  if (!isValidSkillSlug(slug)) {
    return err(
      invalid(
        "The name needs 2 to 64 characters: lower case letters, numbers and _, starting with a letter",
        "slug",
      ),
    );
  }
  const problem = checkFields(
    {
      description: input.description,
      url: input.url,
      inputSchema: input.inputSchema,
      ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
    },
    ctx.value.skills.allowLocalUrls === true,
  );
  if (problem !== undefined) return err(problem);
  const kind = input.kind ?? "webhook";
  if (kind === "mcp") {
    return err(invalid("MCP tools are added by connecting their MCP server", "kind"));
  }
  const method = input.method ?? "POST";
  const access = input.access ?? defaultAccess(method);
  const auth = input.auth ?? "none";
  // A write asks the person first unless the company says otherwise (never with their credential).
  const confirm = input.confirm ?? access === "write";
  const shape = callProblem({
    kind,
    method,
    access,
    auth,
    confirm,
    url: input.url.trim(),
    inputSchema: input.inputSchema,
  });
  if (shape !== undefined) return err(shape);
  const { registry, secretGenerator } = ctx.value.skills;
  if ((await registry.list(ctx.value.company.id)).length >= MAX_SKILLS) {
    return err(invalid(`A company can have at most ${String(MAX_SKILLS)} skills`, "slug"));
  }

  const rule = ruleOf(input.rule);
  if (!rule.ok) return rule;
  if (input.appId !== undefined) {
    const app = await appOf(deps, ctx.value.company.id, input.appId);
    if (!app.ok) return app;
  }

  const id = deps.ids.next();
  const secret = secretGenerator.generate();
  const now = deps.clock.now();
  const skill: SkillRecord = {
    id,
    companyId: ctx.value.company.id,
    slug,
    description: input.description.trim(),
    url: input.url.trim(),
    kind: kind as SkillKind,
    method: method as SkillMethod,
    access: access as SkillAccess,
    auth: auth as SkillAuth,
    confirm,
    inputSchema: input.inputSchema as JsonObject,
    timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT,
    idempotent: input.idempotent ?? false,
    enabled: true,
    version: 1,
    sealedSecret: ctx.value.secrets.seal(secret, id),
    ...(input.appId === undefined ? {} : { appId: input.appId }),
    ...(rule.value === undefined ? {} : { rule: rule.value }),
    createdAt: now,
    updatedAt: now,
  };
  if ((await registry.insert(skill)) === "slug_taken") {
    return err(domainError("CONFLICT", "Ya tienes una skill con ese nombre", "tenant"));
  }
  await note(deps, `${ctx.value.company.name} registró la skill ${slug}`);
  return ok({ skill, secret, advice: adviceFor(skill) });
}

export async function updateSkill(
  deps: ConsoleDeps,
  actor: Actor,
  skillId: string,
  changes: SkillChanges,
): Outcome<{ readonly skill: SkillRecord; readonly advice: readonly string[] }> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  const { registry } = ctx.value.skills;
  const current = await registry.get(ctx.value.company.id, skillId);
  if (current === undefined) return err(notFound("Skill"));
  if (current.kind === "mcp") {
    const fixed = (["description", "url", "inputSchema", "method", "auth"] as const).find(
      (field) => changes[field] !== undefined,
    );
    if (fixed !== undefined) {
      return err(
        invalid(
          "This comes from the MCP server: change it there and read the tools again",
          fixed === "inputSchema" ? "input_schema" : fixed,
        ),
      );
    }
  }
  const problem = checkFields(
    {
      ...(changes.description === undefined ? {} : { description: changes.description }),
      ...(changes.url === undefined ? {} : { url: changes.url }),
      ...(changes.inputSchema === undefined ? {} : { inputSchema: changes.inputSchema }),
      ...(changes.timeoutMs === undefined ? {} : { timeoutMs: changes.timeoutMs }),
    },
    ctx.value.skills.allowLocalUrls === true,
  );
  if (problem !== undefined) return err(problem);
  const rule = ruleOf(changes.rule);
  if (!rule.ok) return rule;

  const description = changes.description?.trim() ?? current.description;
  const url = changes.url?.trim() ?? current.url;
  const inputSchema =
    changes.inputSchema === undefined ? current.inputSchema : (changes.inputSchema as JsonObject);
  const timeoutMs = changes.timeoutMs ?? current.timeoutMs;
  const idempotent = changes.idempotent ?? current.idempotent;
  const method = changes.method ?? current.method;
  const access = changes.access ?? current.access;
  const auth = changes.auth ?? current.auth;
  // Turning a skill into a write with the person's credential keeps the confirmation on.
  const confirm = changes.confirm ?? (mustConfirm(auth, access) ? true : current.confirm);
  const shape = callProblem({
    kind: current.kind,
    method,
    access,
    auth,
    confirm,
    url,
    inputSchema,
  });
  if (shape !== undefined) return err(shape);
  // What the assistant sees or calls changed: a new version. Switching it on or off does not.
  const keptRule = changes.rule === undefined ? current.rule : rule.value;
  const behaviourChanged =
    keptRule !== current.rule ||
    description !== current.description ||
    url !== current.url ||
    method !== current.method ||
    access !== current.access ||
    auth !== current.auth ||
    confirm !== current.confirm ||
    JSON.stringify(inputSchema) !== JSON.stringify(current.inputSchema) ||
    timeoutMs !== current.timeoutMs ||
    idempotent !== current.idempotent;
  const next: SkillRecord = {
    ...withoutRule(current),
    ...(keptRule === undefined ? {} : { rule: keptRule }),
    description,
    url,
    inputSchema,
    timeoutMs,
    idempotent,
    method: method as SkillMethod,
    access: access as SkillAccess,
    auth: auth as SkillAuth,
    confirm,
    enabled: changes.enabled ?? current.enabled,
    version: behaviourChanged ? current.version + 1 : current.version,
    updatedAt: deps.clock.now(),
  };
  await registry.update(next);
  await note(deps, `${ctx.value.company.name} actualizó la skill ${current.slug}`);
  return ok({ skill: next, advice: adviceFor(next) });
}

/** A new signing secret. The old one stops working at once (no overlap window yet). */
export async function rotateSkillSecret(
  deps: ConsoleDeps,
  actor: Actor,
  skillId: string,
): Outcome<{ readonly skill: SkillRecord; readonly secret: string }> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  const { registry, secretGenerator } = ctx.value.skills;
  const current = await registry.get(ctx.value.company.id, skillId);
  if (current === undefined) return err(notFound("Skill"));
  if (current.kind === "mcp") {
    return err(invalid("An MCP tool is not signed: it uses its server's token", "kind"));
  }
  const secret = secretGenerator.generate();
  const next: SkillRecord = {
    ...current,
    sealedSecret: ctx.value.secrets.seal(secret, current.id),
    updatedAt: deps.clock.now(),
  };
  await registry.update(next);
  await note(
    deps,
    `${ctx.value.company.name} cambió el secreto de firma de la skill ${current.slug}`,
  );
  return ok({ skill: next, secret });
}

export async function deleteSkill(deps: ConsoleDeps, actor: Actor, skillId: string): Outcome<true> {
  if (deps.skills === undefined) return unavailable();
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  const current = await deps.skills.registry.get(company.value.id, skillId);
  if (current === undefined) return err(notFound("Skill"));
  await deps.skills.registry.delete(company.value.id, skillId);
  await note(deps, `${company.value.name} eliminó la skill ${current.slug}`);
  return ok(true);
}

/**
 * Calls the company's endpoint once with arguments the company wrote, signed like a real call
 * (mode `test`), so it can check its URL, its signature check and its answer before the assistant
 * uses the skill.
 */
export async function testSkill(
  deps: ConsoleDeps,
  actor: Actor,
  skillId: string,
  args: unknown,
): Outcome<SkillTestReport> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
  const { registry, invoker } = ctx.value.skills;
  const skill = await registry.get(ctx.value.company.id, skillId);
  if (skill === undefined) return err(notFound("Skill"));
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    return err(invalid("The test arguments must be an object", "arguments"));
  }
  if (JSON.stringify(args).length > MAX_TEST_ARGUMENTS_BYTES) {
    return err(invalid("The test arguments are too large", "arguments"));
  }
  const problems = argumentProblems(skill.inputSchema, args as JsonObject);
  if (problems.length > 0) {
    return err(
      domainError(
        "VALIDATION_FAILED",
        "The test arguments do not fit the skill's schema",
        "tenant",
        {
          fields: ["arguments"],
          problems,
        },
      ),
    );
  }
  const target = await callTarget(deps, ctx.value.secrets, skill);
  if (!target.ok) return target;
  const result: SkillInvocationResult = await invoker.invoke({
    ...target.value,
    kind: skill.kind,
    method: skill.method,
    timeoutMs: skill.timeoutMs,
    idempotent: false, // a test is never retried
    slug: skill.slug,
    version: skill.version,
    arguments: args as JsonObject,
    mode: "test",
    callId: `test_${deps.ids.next()}`,
    messageId: `msg_${deps.ids.next()}`,
  });
  const message = result.outcome.ok ? (result.excerpt ?? "") : result.outcome.error.message;
  return ok({
    ok: result.outcome.ok,
    status: result.status ?? null,
    durationMs: result.durationMs,
    message,
  });
}

/**
 * Where a console test call goes and with what credential: a signed skill uses its own secret; an
 * MCP tool goes to its server's current URL with the server's token.
 */
async function callTarget(
  deps: ConsoleDeps,
  secrets: SecretBox,
  skill: SkillRecord,
): Outcome<{
  url: string;
  secret: string;
  bearerToken?: string;
  mcp?: { tool: string; protocolVersion?: string };
}> {
  const unopened = () =>
    err(domainError("INTERNAL_ERROR", "The skill's secret could not be opened", "platform"));
  if (skill.kind !== "mcp") {
    try {
      return ok({ url: skill.url, secret: secrets.open(skill.sealedSecret, skill.id) });
    } catch {
      return unopened();
    }
  }
  const server =
    skill.mcp === undefined
      ? undefined
      : await deps.skills?.mcpServers?.get(skill.companyId, skill.mcp.serverId);
  if (server === undefined || skill.mcp === undefined) return err(notFound("MCP server"));
  if (server.apiKeyId !== null && server.sealedToken === null) {
    // Paused on purpose (its API key is revoked or off for MCP): never call it without the key.
    return err(invalid("This server's API key is revoked or switched off for MCP", "api_key_id"));
  }
  let bearerToken: string | undefined;
  try {
    bearerToken =
      server.sealedToken === null ? undefined : secrets.open(server.sealedToken, server.id);
  } catch {
    return unopened();
  }
  return ok({
    url: server.url,
    secret: "",
    ...(bearerToken === undefined ? {} : { bearerToken }),
    mcp: {
      tool: skill.mcp.tool,
      ...(server.protocolVersion === null ? {} : { protocolVersion: server.protocolVersion }),
    },
  });
}
