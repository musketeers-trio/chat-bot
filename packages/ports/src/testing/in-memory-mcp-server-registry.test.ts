import { InMemoryConsoleStore } from "./in-memory-console-store";
import { InMemoryMcpServerRegistry } from "./in-memory-mcp-server-registry";
import { InMemorySkillRegistry } from "./in-memory-skill-registry";
import { mcpServerRegistryContract } from "./mcp-server-registry.contract";

mcpServerRegistryContract("InMemoryMcpServerRegistry", () => {
  const skills = new InMemorySkillRegistry();
  return Promise.resolve({
    servers: new InMemoryMcpServerRegistry(skills),
    skills,
    store: new InMemoryConsoleStore(),
    close: () => undefined,
  });
});
