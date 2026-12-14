import type { SkillCall, SkillExecutor, SkillOutcome } from "@chatbot/ports";

/**
 * Plays the tenant's side of a skill: applies an effect once per idempotency key and replays the
 * stored outcome for a repeated key, like a company honoring the stable key.
 */
export class TenantSide implements SkillExecutor {
  /** One entry per effect actually applied. A duplicate effect would show up here twice. */
  readonly effects: SkillCall[] = [];
  /** Every `execute` call, including the ones answered from the stored outcome. */
  invocations = 0;
  /**
   * The next new effect is applied and stored, then the worker "dies": that call never returns.
   * The caller is abandoned, exactly what a killed process looks like from the outside.
   */
  hangAfterEffect = false;
  /** Resolves when a call hung after its effect. */
  readonly reached: Promise<void>;
  private signalReached: () => void = () => undefined;
  private readonly outcomes = new Map<string, SkillOutcome>();

  constructor() {
    this.reached = new Promise<void>((resolve) => {
      this.signalReached = resolve;
    });
  }

  async execute(call: SkillCall): Promise<SkillOutcome> {
    this.invocations += 1;
    const stored = this.outcomes.get(call.idempotencyKey);
    if (stored !== undefined) return stored;
    const name = call.arguments["name"];
    const outcome: SkillOutcome = {
      ok: true,
      data: { created: typeof name === "string" ? name : "", key: call.idempotencyKey },
    };
    this.outcomes.set(call.idempotencyKey, outcome);
    this.effects.push(call);
    if (this.hangAfterEffect) {
      this.hangAfterEffect = false;
      this.signalReached();
      await new Promise<never>(() => undefined);
    }
    return outcome;
  }
}
