import { argumentProblems, missingSkillMessage } from "@chatbot/domain";
import type { Run } from "@chatbot/domain";
import type {
  Clock,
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
  /**
   * Tells whether the person's credential has expired. Without it a credential is never used: a
   * skill that acts as the person then answers that the session is missing.
   */
  readonly clock?: Clock;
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
          message: missingSkillMessage(call.skill),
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

    // The run engine pauses for the person's confirmation and says so with `approved`. A skill that
    // needs it never runs without that, even if its definition changed after the run began.
    if (skill.confirm && call.approved !== true) {
      return {
        ok: false,
        error: {
          code: "skill.error.approval_required",
          message: `The skill "${skill.slug}" needs the person's confirmation before it runs`,
        },
      };
    }

    let bearerToken: string | undefined;
    if (skill.auth === "user_token") {
      bearerToken = await this.openCredential(call, run);
      if (bearerToken === undefined) {
        return {
          ok: false,
          error: {
            code: "skill.error.auth_required",
            message: "The person's session is missing or has expired. Ask them to sign in again.",
          },
        };
      }
    }

    const secret = this.deps.secrets.open(skill.sealedSecret, skill.id);
    const result = await this.deps.invoker.invoke({
      url: skill.url,
      kind: skill.kind,
      method: skill.method,
      ...(bearerToken === undefined ? {} : { bearerToken }),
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

  /** The person's credential for the run's conversation, in the clear, or `undefined` if unusable. */
  private async openCredential(call: SkillCall, run: Run): Promise<string | undefined> {
    const { clock } = this.deps;
    if (clock === undefined) return undefined;
    const stored = await this.deps.persistence.withTenant(call.tenantId, (r) =>
      r.endUserCredentials.get(run.conversationId),
    );
    if (stored === undefined || stored.expiresAt <= clock.now()) return undefined;
    try {
      // Sealed for this conversation only: a credential copied from another one does not open.
      return this.deps.secrets.open(stored.sealed, run.conversationId);
    } catch {
      return undefined;
    }
  }
}
