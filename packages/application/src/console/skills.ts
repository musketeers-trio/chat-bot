import {
  descriptionAdvice,
  domainError,
  err,
  isValidSkillSlug,
  argumentProblems,
  ok,
  strictSchemaProblems,
  type JsonObject,
} from "@chatbot/domain";
import type { SkillInvocationResult, SkillRecord } from "@chatbot/ports";

import { invalid, notFound, ownCompany } from "./guards";
import type { Actor, ConsoleDeps, Outcome } from "./types";

export type { SkillDeps } from "./types";

const MAX_SKILLS = 50;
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
  readonly inputSchema: unknown;
  readonly timeoutMs?: number;
  readonly idempotent?: boolean;
}

export interface SkillChanges {
  readonly description?: string;
  readonly url?: string;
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
function urlProblem(value: string, allowLocal: boolean): string | undefined {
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

export async function listSkills(deps: ConsoleDeps, actor: Actor): Outcome<readonly SkillRecord[]> {
  if (deps.skills === undefined) return unavailable();
  const company = await ownCompany(deps.store, actor);
  if (!company.ok) return company;
  return ok(await deps.skills.registry.list(company.value.id));
}

export async function createSkill(
  deps: ConsoleDeps,
  actor: Actor,
  input: SkillInput,
): Outcome<RegisteredSkill> {
  const ctx = await context(deps, actor, { approved: true });
  if (!ctx.ok) return ctx;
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
  const { registry, secretGenerator } = ctx.value.skills;
  if ((await registry.list(ctx.value.company.id)).length >= MAX_SKILLS) {
    return err(invalid(`A company can have at most ${String(MAX_SKILLS)} skills`, "slug"));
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
    inputSchema: input.inputSchema as JsonObject,
    timeoutMs: input.timeoutMs ?? DEFAULT_TIMEOUT,
    idempotent: input.idempotent ?? false,
    enabled: true,
    version: 1,
    sealedSecret: ctx.value.secrets.seal(secret, id),
    createdAt: now,
    updatedAt: now,
  };
  if ((await registry.insert(skill)) === "slug_taken") {
    return err(domainError("CONFLICT", "Ya tienes una skill con ese nombre", "tenant"));
  }
  await note(deps, `${ctx.value.company.name} registró la skill ${slug}`);
  return ok({ skill, secret, advice: descriptionAdvice(skill.description) });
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

  const description = changes.description?.trim() ?? current.description;
  const url = changes.url?.trim() ?? current.url;
  const inputSchema =
    changes.inputSchema === undefined ? current.inputSchema : (changes.inputSchema as JsonObject);
  const timeoutMs = changes.timeoutMs ?? current.timeoutMs;
  const idempotent = changes.idempotent ?? current.idempotent;
  // What the assistant sees or calls changed: a new version. Switching it on or off does not.
  const behaviourChanged =
    description !== current.description ||
    url !== current.url ||
    JSON.stringify(inputSchema) !== JSON.stringify(current.inputSchema) ||
    timeoutMs !== current.timeoutMs ||
    idempotent !== current.idempotent;
  const next: SkillRecord = {
    ...current,
    description,
    url,
    inputSchema,
    timeoutMs,
    idempotent,
    enabled: changes.enabled ?? current.enabled,
    version: behaviourChanged ? current.version + 1 : current.version,
    updatedAt: deps.clock.now(),
  };
  await registry.update(next);
  await note(deps, `${ctx.value.company.name} actualizó la skill ${current.slug}`);
  return ok({ skill: next, advice: descriptionAdvice(description) });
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
  let secret: string;
  try {
    secret = ctx.value.secrets.open(skill.sealedSecret, skill.id);
  } catch {
    return err(domainError("INTERNAL_ERROR", "The skill's secret could not be opened", "platform"));
  }
  const result: SkillInvocationResult = await invoker.invoke({
    url: skill.url,
    timeoutMs: skill.timeoutMs,
    idempotent: false, // a test is never retried
    secret,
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
