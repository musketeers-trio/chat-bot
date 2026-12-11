import { argumentProblems, type ToolDefinition, type Run } from "@chatbot/domain";
import type {
  Clock,
  CompanyOfRun,
  Persistence,
  RunToolsResolver,
  SecretBox,
  SkillCall,
  SkillExecutor,
  SkillInvoker,
  SkillOutcome,
  SkillRegistry,
} from "@chatbot/ports";

export interface SkillExecutionDeps {
  readonly persistence: Persistence;
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
  /** Opens each skill's signing secret. */
  readonly secrets: SecretBox;
  readonly invoker: SkillInvoker;
  /** Tells whether the person's credential has expired. */
  readonly clock: Clock;
}

const notAllowed = (slug: string): SkillOutcome => ({
  ok: false,
  error: {
    code: "skill.error.not_allowed",
    message: `The skill ${slug} is not available for this assistant`,
  },
});

const errorOutcome = (code: string, message: string): SkillOutcome => ({
  ok: false,
  error: { code, message },
});

/**
 * Runs one tool call as a skill of the company the run belongs to. A skill that does not exist,
 * is switched off or belongs to another company looks the same to the model: not allowed.
 * Failures of the company's endpoint come back as data. A thrown error is the platform's own
 * failure (the job is retried and the model never sees it).
 */
export function createSkillExecutor(deps: SkillExecutionDeps): SkillExecutor {
  return {
    async execute(call: SkillCall): Promise<SkillOutcome> {
      const run = await deps.persistence.withTenant(call.tenantId, (r) => r.runs.get(call.runId));
      if (run === undefined) return notAllowed(call.skill);
      const owner = await deps.companyOf(run);
      if (owner === undefined) return notAllowed(call.skill);
      const skill = await deps.registry.findBySlug(owner.companyId, call.skill);
      if (skill?.enabled !== true) return notAllowed(call.skill);

      const problems = argumentProblems(skill.inputSchema, call.arguments);
      if (problems.length > 0) {
        return {
          ok: false,
          error: {
            code: "skill.error.schema",
            message: `The arguments do not fit the skill: ${problems.join("; ")}`,
            details: { direction: "input", problems },
          },
        };
      }

      // The run engine pauses for the person's confirmation and says so with `approved`. A skill
      // that needs it is never run without that, even if its definition changed since the run began.
      if (skill.confirm && call.approved !== true) {
        return errorOutcome(
          "skill.error.approval_required",
          `The skill ${call.skill} needs the person's confirmation before it runs`,
        );
      }

      let bearerToken: string | undefined;
      if (skill.auth === "user_token") {
        bearerToken = await openCredential(deps, call.tenantId, run);
        if (bearerToken === undefined) {
          return errorOutcome(
            "skill.error.auth_required",
            "The person's session is missing or has expired. Ask them to sign in again.",
          );
        }
      }

      const secret = deps.secrets.open(skill.sealedSecret, skill.id);
      const result = await deps.invoker.invoke({
        url: skill.url,
        kind: skill.kind,
        method: skill.method,
        timeoutMs: skill.timeoutMs,
        idempotent: skill.idempotent,
        secret,
        ...(bearerToken === undefined ? {} : { bearerToken }),
        slug: skill.slug,
        version: skill.version,
        arguments: call.arguments,
        mode: "live",
        callId: call.callId,
        // Stable across retries of the job, so the company can deduplicate.
        messageId: call.idempotencyKey,
        runId: run.id,
        conversationId: run.conversationId,
      });
      return result.outcome;
    },
  };
}

/** The person's credential for this run's conversation, in the clear, or `undefined` if it cannot be used. */
async function openCredential(
  deps: SkillExecutionDeps,
  tenantId: Run["tenantId"],
  run: Run,
): Promise<string | undefined> {
  const stored = await deps.persistence.withTenant(tenantId, (r) =>
    r.endUserCredentials.get(run.conversationId),
  );
  if (stored === undefined || stored.expiresAt <= deps.clock.now()) return undefined;
  try {
    // Sealed for this conversation only: a credential copied from another one does not open.
    return deps.secrets.open(stored.sealed, run.conversationId);
  } catch {
    return undefined;
  }
}

/** The tools the assistant is offered in a run: the enabled skills of the run's company. */
export function createRunToolsResolver(deps: {
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
}): RunToolsResolver {
  return async (run: Run): Promise<readonly ToolDefinition[]> => {
    const owner = await deps.companyOf(run);
    if (owner === undefined) return [];
    return (await deps.registry.listEnabled(owner.companyId)).map((s) => ({
      name: s.slug,
      description: s.description,
      inputSchema: s.inputSchema,
      ...(s.confirm ? { requiresApproval: true } : {}),
    }));
  };
}
