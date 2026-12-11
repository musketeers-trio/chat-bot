import type { CompanyOfRun, RunToolsResolver, SkillRecord, SkillRegistry } from "@chatbot/ports";

/**
 * The tools the model is offered in a run: the enabled skills of the run's company, named by
 * slug. A skill with `confirm` is marked so the run pauses for a person's approval before it runs.
 */
export function createRunTools(deps: {
  readonly companyOf: CompanyOfRun;
  readonly registry: SkillRegistry;
}): RunToolsResolver {
  return async (run) => {
    const owner = await deps.companyOf(run);
    if (owner === undefined) return [];
    const skills = await deps.registry.listEnabled(owner.companyId);
    return skills.map(toTool).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };
}

const toTool = (skill: SkillRecord) => ({
  name: skill.slug,
  description: skill.description,
  inputSchema: skill.inputSchema,
  requiresApproval: skill.confirm,
});
