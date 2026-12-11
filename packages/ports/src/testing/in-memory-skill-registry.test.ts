import { InMemoryConsoleStore } from "./in-memory-console-store";
import { InMemorySkillRegistry } from "./in-memory-skill-registry";
import { skillRegistryContract } from "./skill-registry.contract";

skillRegistryContract("InMemorySkillRegistry", () =>
  Promise.resolve({
    registry: new InMemorySkillRegistry(),
    store: new InMemoryConsoleStore(),
    close: () => undefined,
  }),
);
