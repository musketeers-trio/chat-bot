import type { CompanyOfRun, SkillRecord } from "@chatbot/ports";
import { InMemorySkillRegistry, sampleRun } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { createRunTools } from "./run-tools";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";

const skill = (slug: string, over: Partial<SkillRecord> = {}): SkillRecord => ({
  id: `id-${slug}`,
  companyId: COMPANY,
  slug,
  description: `does ${slug}`,
  url: "https://x.example.com",
  kind: "webhook",
  method: "POST",
  access: "write",
  auth: "none",
  confirm: false,
  inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
  timeoutMs: 5_000,
  idempotent: false,
  enabled: true,
  version: 1,
  sealedSecret: "s",
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

describe("createRunTools", () => {
  it("offers the run's company's enabled skills as tools, sorted", async () => {
    const registry = new InMemorySkillRegistry();
    await registry.insert(skill("b_second"));
    await registry.insert(skill("a_first"));
    await registry.insert(skill("c_off", { enabled: false }));
    await registry.insert(skill("d_other", { companyId: "00000000-0000-4000-8000-0000000000c2" }));
    const companyOf: CompanyOfRun = () =>
      Promise.resolve({ companyId: COMPANY, viaConsole: false });
    const tools = await createRunTools({ companyOf, registry })(sampleRun());
    expect(tools.map((t) => t.name)).toEqual(["a_first", "b_second"]);
    expect(tools[0]).toMatchObject({ description: "does a_first", requiresApproval: false });
  });

  it("offers nothing when the run belongs to no company", async () => {
    const registry = new InMemorySkillRegistry();
    await registry.insert(skill("a_first"));
    const tools = await createRunTools({ companyOf: () => Promise.resolve(undefined), registry })(
      sampleRun(),
    );
    expect(tools).toEqual([]);
  });

  it("marks the skills that need confirmation, so the run pauses before they run", async () => {
    const registry = new InMemorySkillRegistry();
    await registry.insert(skill("a_writes", { confirm: true, auth: "user_token", kind: "http" }));
    await registry.insert(skill("b_reads", { access: "read" }));
    const companyOf: CompanyOfRun = () =>
      Promise.resolve({ companyId: COMPANY, viaConsole: false });
    const tools = await createRunTools({ companyOf, registry })(sampleRun());
    expect(tools.map((t) => [t.name, t.requiresApproval])).toEqual([
      ["a_writes", true],
      ["b_reads", false],
    ]);
  });
});
