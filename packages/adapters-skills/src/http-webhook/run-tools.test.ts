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

  describe("in a thread of one app", () => {
    const TIENDA = "00000000-0000-4000-8000-0000000000d1";
    const SOPORTE = "00000000-0000-4000-8000-0000000000d2";
    const app = (skills?: boolean) => ({
      id: TIENDA,
      companyId: COMPANY,
      name: "Tienda",
      createdAt: 1,
      config: skills === undefined ? {} : { skills },
    });
    const companyOf: CompanyOfRun = () =>
      Promise.resolve({ companyId: COMPANY, viaConsole: false, appId: TIENDA });

    it("offers only that app's skills, each with its own rule", async () => {
      const registry = new InMemorySkillRegistry();
      await registry.insert(skill("a_tienda", { appId: TIENDA, rule: "Pide el pedido." }));
      await registry.insert(skill("b_soporte", { appId: SOPORTE }));
      await registry.insert(skill("c_loose"));
      const apps = { getApp: () => Promise.resolve(app()) };
      const tools = await createRunTools({ companyOf, registry, apps })(sampleRun());
      expect(tools.map((t) => t.name)).toEqual(["a_tienda"]);
      expect(tools[0]?.description).toBe(
        "does a_tienda\n\nRule set by the company for this skill: Pide el pedido.",
      );
    });

    it("offers nothing when the app turned its skills off, or when the app is gone", async () => {
      const registry = new InMemorySkillRegistry();
      await registry.insert(skill("a_tienda", { appId: TIENDA }));
      const off = { getApp: () => Promise.resolve(app(false)) };
      expect(await createRunTools({ companyOf, registry, apps: off })(sampleRun())).toEqual([]);
      const gone = { getApp: () => Promise.resolve(undefined) };
      expect(await createRunTools({ companyOf, registry, apps: gone })(sampleRun())).toEqual([]);
    });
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
