import type { SkillCall, SkillExecutor, SkillOutcome } from "../skills";

export type SkillHandler = (call: SkillCall) => SkillOutcome | Promise<SkillOutcome>;

/**
 * Plays the tenant's side: applies an effect once per idempotency key and replays the stored
 * outcome for a repeated key, like a tenant honoring the stable `webhook-id`.
 */
export class FakeSkillExecutor implements SkillExecutor {
  /** One entry per effect actually applied. A duplicate effect would show up here twice. */
  readonly effects: SkillCall[] = [];
  /** Every `execute` call, including repeats that were answered from the stored outcome. */
  invocations = 0;
  private readonly outcomes = new Map<string, SkillOutcome>();
  private readonly crashKeys = new Set<string>();

  constructor(private readonly handlers: Readonly<Record<string, SkillHandler>>) {}

  /** The next execution of `key` applies its effect, then throws like a killed worker. */
  crashAfterEffectOnce(key: string): void {
    this.crashKeys.add(key);
  }

  async execute(call: SkillCall): Promise<SkillOutcome> {
    this.invocations += 1;
    const stored = this.outcomes.get(call.idempotencyKey);
    if (stored !== undefined) return stored;
    const handler = this.handlers[call.skill];
    const outcome: SkillOutcome =
      handler === undefined
        ? { ok: false, error: { code: "skill.error.http", message: `Unknown skill ${call.skill}` } }
        : await handler(call);
    this.outcomes.set(call.idempotencyKey, outcome);
    this.effects.push(call);
    if (this.crashKeys.delete(call.idempotencyKey)) throw new Error("simulated worker crash");
    return outcome;
  }
}
