import type { BotVersionId, RunConfiguration } from "@chatbot/domain";

import type { RunConfigurationSource } from "../persistence";

export class InMemoryRunConfigurationSource implements RunConfigurationSource {
  private readonly configurations = new Map<string, RunConfiguration>();

  set(configuration: RunConfiguration): void {
    this.configurations.set(configuration.botVersionId, configuration);
  }

  load(botVersionId: BotVersionId): Promise<RunConfiguration | undefined> {
    return Promise.resolve(this.configurations.get(botVersionId));
  }
}
