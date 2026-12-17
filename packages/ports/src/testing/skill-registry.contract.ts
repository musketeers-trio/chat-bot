import { afterEach, describe, expect, it } from "vitest";

import type { CompanyRecord, ConsoleStore } from "../console";
import type { SkillRecord, SkillRegistry } from "../skills";

export interface SkillRegistryHarness {
  readonly registry: SkillRegistry;
  /** Skills belong to companies, so the store that holds them is needed to create two. */
  readonly store: ConsoleStore;
  close(): Promise<void> | void;
}

const A = "00000000-0000-4000-8000-0000000000c1";
const B = "00000000-0000-4000-8000-0000000000c2";

const company = (id: string, email: string): CompanyRecord => ({
  id,
  name: id,
  domain: "x.co",
  adminEmail: email,
  status: "approved",
  createdAt: 1,
  cap: { rpm: 1, monthlyTokens: 1 },
  limits: { rpm: 1, monthlyTokens: 1 },
  rules: {
    onlyMyBusiness: false,
    noPrices: false,
    handoff: false,
    hidePersonalData: false,
    extra: "",
  },
  byok: null,
});

const skill = (over: Partial<SkillRecord> = {}): SkillRecord => ({
  id: "00000000-0000-4000-8000-0000000000f1",
  companyId: A,
  slug: "crear_servicio",
  description: "Crea un servicio. Úsala cuando pidan una grúa.",
  url: "https://sos.example.com/hooks/crear",
  kind: "webhook",
  method: "POST",
  access: "write",
  auth: "none",
  confirm: false,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { address: { type: "string" }, notes: { type: ["string", "null"] } },
    required: ["address", "notes"],
  },
  timeoutMs: 5_000,
  idempotent: false,
  enabled: true,
  version: 1,
  sealedSecret: "v1.sealed",
  createdAt: 1_000,
  updatedAt: 1_000,
  ...over,
});

/** Behaviour every `SkillRegistry` must have. */
export function skillRegistryContract(
  name: string,
  create: () => Promise<SkillRegistryHarness>,
): void {
  describe(`SkillRegistry contract: ${name}`, () => {
    let harness: SkillRegistryHarness | undefined;
    const open = async (): Promise<SkillRegistry> => {
      harness = await create();
      for (const [id, email] of [
        [A, "a@a.co"],
        [B, "b@b.co"],
      ] as const) {
        await harness.store.createCompanyAccount(company(id, email), {
          id: id.replace("c", "a"),
          email,
          passwordHash: "h",
          role: "company",
          companyId: id,
          createdAt: 1,
        });
      }
      return harness.registry;
    };
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it("stores a skill and reads it back exactly, by id and by slug", async () => {
      const registry = await open();
      expect(await registry.insert(skill())).toBe("created");
      expect(await registry.get(A, skill().id)).toEqual(skill());
      expect(await registry.findBySlug(A, "crear_servicio")).toEqual(skill());
      expect(await registry.get(A, "00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
      expect(await registry.findBySlug(A, "nope")).toBeUndefined();
    });

    it("stores an http skill with its method, access and {param} URL exactly", async () => {
      const registry = await open();
      const http = skill({
        kind: "http",
        method: "GET",
        access: "read",
        auth: "user_token",
        url: "https://api.sos.example.com/v1/services/{id}",
      });
      await registry.insert(http);
      expect(await registry.get(A, http.id)).toEqual(http);
      const changed = {
        ...http,
        kind: "http" as const,
        method: "DELETE" as const,
        access: "write" as const,
        confirm: true,
      };
      await registry.update(changed);
      expect(await registry.get(A, http.id)).toEqual(changed);
    });

    it("refuses a second skill with the same slug in the company, but allows it in another", async () => {
      const registry = await open();
      await registry.insert(skill());
      expect(await registry.insert(skill({ id: "00000000-0000-4000-8000-0000000000f2" }))).toBe(
        "slug_taken",
      );
      expect(
        await registry.insert(skill({ id: "00000000-0000-4000-8000-0000000000f3", companyId: B })),
      ).toBe("created");
      expect(await registry.list(A)).toHaveLength(1);
    });

    it("never shows one company's skills to another", async () => {
      const registry = await open();
      await registry.insert(skill());
      expect(await registry.list(B)).toEqual([]);
      expect(await registry.get(B, skill().id)).toBeUndefined();
      expect(await registry.findBySlug(B, "crear_servicio")).toBeUndefined();
      await registry.update(skill({ companyId: B, description: "hijacked" }));
      await registry.delete(B, skill().id);
      expect((await registry.get(A, skill().id))?.description).toBe(skill().description);
    });

    it("lists by slug, and only the enabled ones for the assistant", async () => {
      const registry = await open();
      await registry.insert(skill({ id: "00000000-0000-4000-8000-0000000000f2", slug: "b_dos" }));
      await registry.insert(
        skill({ id: "00000000-0000-4000-8000-0000000000f3", slug: "a_uno", enabled: false }),
      );
      await registry.insert(skill({ id: "00000000-0000-4000-8000-0000000000f4", slug: "c_tres" }));
      expect((await registry.list(A)).map((s) => s.slug)).toEqual(["a_uno", "b_dos", "c_tres"]);
      expect((await registry.listEnabled(A)).map((s) => s.slug)).toEqual(["b_dos", "c_tres"]);
    });

    it("updates every editable field, including the version and the sealed secret", async () => {
      const registry = await open();
      await registry.insert(skill());
      const next = skill({
        description: "Otra descripción. Con dos frases.",
        url: "https://sos.example.com/v2",
        inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
        timeoutMs: 12_000,
        idempotent: true,
        enabled: false,
        version: 2,
        sealedSecret: "v1.other",
        updatedAt: 9_000,
      });
      await registry.update(next);
      expect(await registry.get(A, skill().id)).toEqual(next);
    });

    it("keeps the app and the rule of a skill; an edit changes the rule, never the app", async () => {
      const registry = await open();
      const APP = "00000000-0000-4000-8000-0000000000d1";
      await harness?.store.saveApp({
        id: APP,
        companyId: A,
        name: "Tienda",
        createdAt: 1,
        config: {},
      });
      const withRule = skill({ appId: APP, rule: "Solo para clientes con pedido abierto." });
      await registry.insert(withRule);
      expect(await registry.get(A, skill().id)).toEqual(withRule);
      expect(await registry.list(A)).toEqual([withRule]);
      await registry.update(skill({ rule: "Pide el número de pedido antes.", version: 2 }));
      expect(await registry.get(A, skill().id)).toEqual(
        skill({ appId: APP, rule: "Pide el número de pedido antes.", version: 2 }),
      );
      await registry.update(skill({ appId: APP, version: 3 }));
      expect(await registry.get(A, skill().id)).toEqual(skill({ appId: APP, version: 3 }));
    });

    it("deletes a skill and leaves the others", async () => {
      const registry = await open();
      await registry.insert(skill());
      await registry.insert(skill({ id: "00000000-0000-4000-8000-0000000000f2", slug: "otra" }));
      await registry.delete(A, skill().id);
      expect((await registry.list(A)).map((s) => s.slug)).toEqual(["otra"]);
      await registry.delete(A, skill().id);
    });
  });
}
