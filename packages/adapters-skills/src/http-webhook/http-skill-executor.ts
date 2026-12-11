import { argumentProblems } from "@chatbot/domain";
import type {
  CompanyOfRun,
  Persistence,
  SecretBox,
  SkillCall,
  SkillExecutor,
  SkillInvoker,
  SkillOutcome,
  SkillRegistry,
} from "@chatbot/ports";

export interface HttpSkillExecutorDeps {
  readonly persistence: Persistence;
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
  /** Opens the skills' sealed signing secrets. The skill id is the associated data. */
  readonly secrets: SecretBox;
  readonly invoker: SkillInvoker;
}

/**
 * Runs a tool call the model made against the company's own skill.
 *
 * Whose skill it is comes from the run, never from the model. A problem the model can fix (bad
 * arguments, an unknown name) is returned as data; a problem of ours (a lost run, a secret that
 * cannot be opened) throws, so the job is retried and the model never sees it.
 */
export class HttpSkillExecutor implements SkillExecutor {
  constructor(private readonly deps: HttpSkillExecutorDeps) {}

  async execute(call: SkillCall): Promise<SkillOutcome> {
    const run = await this.deps.persistence.withTenant(call.tenantId, (r) =>
      r.runs.get(call.runId),
    );
    if (run === undefined) throw new Error("The run of a skill call could not be found");

    const owner = await this.deps.companyOf(run);
    const skill =
      owner === undefined
        ? undefined
        : await this.deps.registry.findBySlug(owner.companyId, call.skill);
    if (skill?.enabled !== true) {
      return {
        ok: false,
        error: {
          code: "skill.error.unknown",
          message: `There is no available skill named "${call.skill}"`,
        },
      };
    }

    const problems = argumentProblems(skill.inputSchema, call.arguments);
    if (problems.length > 0) {
      return {
        ok: false,
        error: {
          code: "skill.error.schema",
          message: `The arguments for "${skill.slug}" do not fit its schema: ${problems.join("; ")}`,
          details: { direction: "input", problems },
        },
      };
    }

    const secret = this.deps.secrets.open(skill.sealedSecret, skill.id);
    const result = await this.deps.invoker.invoke({
      url: skill.url,
      timeoutMs: skill.timeoutMs,
      idempotent: skill.idempotent,
      secret,
      slug: skill.slug,
      version: skill.version,
      arguments: call.arguments,
      mode: "live",
      callId: call.callId,
      messageId: call.idempotencyKey,
      runId: run.id,
      conversationId: run.conversationId,
    });
    return result.outcome;
  }
}
