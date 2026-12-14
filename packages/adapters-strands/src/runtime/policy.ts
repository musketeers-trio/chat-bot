import { BeforeToolCallEvent, type Agent } from "@strands-agents/sdk";

/**
 * The company's policy can only restrict: a denied tool is never run and the model is told so as
 * data. There is deliberately no way here to allow something the bot version does not offer.
 */
export function restrictTools(agent: Agent, denied: ReadonlySet<string>): void {
  agent.addHook(BeforeToolCallEvent, (event) => {
    if (denied.has(event.toolUse.name)) {
      event.cancel = `skill.error.not_allowed: ${event.toolUse.name} is not allowed by the company's policy`;
    }
  });
}
