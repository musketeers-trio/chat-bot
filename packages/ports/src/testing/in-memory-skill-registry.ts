import type { SkillRecord, SkillRegistry } from "../skills";

/** Plain-object registry for tests. */
export class InMemorySkillRegistry implements SkillRegistry {
  private readonly skills = new Map<string, SkillRecord>();

  list(companyId: string): Promise<readonly SkillRecord[]> {
    return Promise.resolve(
      [...this.skills.values()]
        .filter((s) => s.companyId === companyId)
        .sort((a, b) => a.slug.localeCompare(b.slug)),
    );
  }

  async listEnabled(companyId: string): Promise<readonly SkillRecord[]> {
    return (await this.list(companyId)).filter((s) => s.enabled);
  }

  get(companyId: string, id: string): Promise<SkillRecord | undefined> {
    const found = this.skills.get(id);
    return Promise.resolve(found?.companyId === companyId ? found : undefined);
  }

  findBySlug(companyId: string, slug: string): Promise<SkillRecord | undefined> {
    return Promise.resolve(
      [...this.skills.values()].find((s) => s.companyId === companyId && s.slug === slug),
    );
  }

  async insert(skill: SkillRecord): Promise<"created" | "slug_taken"> {
    if ((await this.findBySlug(skill.companyId, skill.slug)) !== undefined) return "slug_taken";
    this.skills.set(skill.id, withoutEmptyRule(skill));
    return "created";
  }

  update(skill: SkillRecord): Promise<void> {
    const current = this.skills.get(skill.id);
    if (current?.companyId === skill.companyId) {
      // The app is set on insert only: a skill never moves to another app.
      this.skills.set(skill.id, {
        ...withoutEmptyRule(without(skill, "appId")),
        ...(current.appId === undefined ? {} : { appId: current.appId }),
      });
    }
    return Promise.resolve();
  }

  delete(companyId: string, id: string): Promise<void> {
    if (this.skills.get(id)?.companyId === companyId) this.skills.delete(id);
    return Promise.resolve();
  }
}

/** An empty rule is no rule, as in the database (stored as ''). */
function withoutEmptyRule<T extends Omit<SkillRecord, "appId">>(skill: T): Omit<T, "rule"> | T {
  return skill.rule === "" ? without(skill, "rule") : skill;
}

/** A copy without one optional field (records are readonly, so the field cannot be deleted in place). */
function without<T extends object, K extends keyof T>(record: T, field: K): Omit<T, K> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== String(field)),
  ) as Omit<T, K>;
}
