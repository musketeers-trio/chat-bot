import type { McpServerRecord, McpServerRegistry, SkillRegistry } from "../skills";

/** Plain-object registry for tests. Deleting a server removes its skills from `skills`. */
export class InMemoryMcpServerRegistry implements McpServerRegistry {
  private readonly servers = new Map<string, McpServerRecord>();

  constructor(private readonly skills: SkillRegistry) {}

  list(companyId: string): Promise<readonly McpServerRecord[]> {
    return Promise.resolve(
      [...this.servers.values()]
        .filter((s) => s.companyId === companyId)
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    );
  }

  get(companyId: string, id: string): Promise<McpServerRecord | undefined> {
    const found = this.servers.get(id);
    return Promise.resolve(found?.companyId === companyId ? found : undefined);
  }

  insert(server: McpServerRecord): Promise<"created" | "slug_taken"> {
    const taken = [...this.servers.values()].some(
      (s) => s.companyId === server.companyId && s.slug === server.slug,
    );
    if (taken) return Promise.resolve("slug_taken");
    this.servers.set(server.id, server);
    return Promise.resolve("created");
  }

  update(server: McpServerRecord): Promise<void> {
    const current = this.servers.get(server.id);
    if (current?.companyId === server.companyId) {
      this.servers.set(server.id, { ...server, slug: current.slug });
    }
    return Promise.resolve();
  }

  async delete(companyId: string, id: string): Promise<void> {
    if (this.servers.get(id)?.companyId !== companyId) return;
    for (const skill of await this.skills.list(companyId)) {
      if (skill.mcp?.serverId === id) await this.skills.delete(companyId, skill.id);
    }
    this.servers.delete(id);
  }
}
