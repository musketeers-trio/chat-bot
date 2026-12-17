import type {
  CompanyOfRun,
  ConsoleStore,
  RunToolsResolver,
  SkillRecord,
  SkillRegistry,
} from "@chatbot/ports";

/**
 * The tools the model is offered in a run: the enabled skills of the run's company, named by
 * slug. A skill with `confirm` is marked so the run pauses for a person's approval before it runs.
 * In a thread opened for one app, only that app's skills, and none when the app turned them off.
 */
export function createRunTools(deps: {
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
  /** Reads the app of the thread, for its on/off switch. Without it the switch is not read. */
  readonly apps?: Pick<ConsoleStore, "getApp">;
}): RunToolsResolver {
  return async (run) => {
    const owner = await deps.companyOf(run);
    if (owner === undefined) return [];
    let skills = await deps.registry.listEnabled(owner.companyId);
    if (owner.appId !== undefined) {
      if (deps.apps !== undefined) {
        const app = await deps.apps.getApp(owner.companyId, owner.appId);
        if (app === undefined || app.config.skills === false) return [];
      }
      skills = skills.filter((s) => s.appId === owner.appId);
    }
    return skills.map(toTool).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };
}

const toTool = (skill: SkillRecord) => ({
  name: skill.slug,
  // The company's own rule for the skill travels with its description: the model reads it when it
  // decides to call the skill. It is the company's configuration, not text from the conversation.
  description:
    skill.rule === undefined
      ? skill.description
      : `${skill.description}\n\nRule set by the company for this skill: ${skill.rule}`,
  inputSchema: skill.inputSchema,
  requiresApproval: skill.confirm,
});
