import { afterEach, describe, expect, it } from "vitest";

import type { CompanyRecord, ConsoleStore } from "../console";
import type { McpServerRecord, McpServerRegistry, SkillRecord, SkillRegistry } from "../skills";

export interface McpServerRegistryHarness {
  readonly servers: McpServerRegistry;
  /** The skills of a server live in the skill registry, and go when the server goes. */
  readonly skills: SkillRegistry;
  readonly store: ConsoleStore;
  close(): Promise<void> | void;
}

const A = "00000000-0000-4000-8000-0000000000c1";
const B = "00000000-0000-4000-8000-0000000000c2";
const SERVER = "00000000-0000-4000-8000-0000000000d1";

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

const server = (over: Partial<McpServerRecord> = {}): McpServerRecord => ({
  id: SERVER,
  companyId: A,
  slug: "crm",
  url: "https://mcp.sos.example.com/mcp",
  sealedToken: "v1.sealed-token",
  apiKeyId: null,
  protocolVersion: "2026-07-28",
  syncedAt: 2_000,
  createdAt: 1_000,
  updatedAt: 2_000,
  ...over,
});

const tool = (over: Partial<SkillRecord> = {}): SkillRecord => ({
  id: "00000000-0000-4000-8000-0000000000e1",
  companyId: A,
  slug: "crm__get_customer",
  description: "Looks up a customer by email.",
  url: "https://mcp.sos.example.com/mcp",
  kind: "mcp",
  method: "POST",
  access: "write",
  auth: "none",
  confirm: true,
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: { email: { type: "string" } },
    required: ["email"],
  },
  timeoutMs: 5_000,
  idempotent: false,
  enabled: false,
  version: 1,
  sealedSecret: "",
  mcp: { serverId: SERVER, tool: "get-customer" },
  createdAt: 1_000,
  updatedAt: 1_000,
  ...over,
});

/** Behaviour every `McpServerRegistry` must have. */
export function mcpServerRegistryContract(
  name: string,
  create: () => Promise<McpServerRegistryHarness>,
): void {
  describe(`McpServerRegistry contract: ${name}`, () => {
    let harness: McpServerRegistryHarness | undefined;
    const open = async (): Promise<McpServerRegistryHarness> => {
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
      return harness;
    };
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it("stores a server and reads it back exactly, with or without a token", async () => {
      const { servers } = await open();
      expect(await servers.insert(server())).toBe("created");
      expect(await servers.get(A, SERVER)).toEqual(server());
      const bare = server({
        id: "00000000-0000-4000-8000-0000000000d2",
        slug: "docs",
        sealedToken: null,
        protocolVersion: null,
        syncedAt: null,
      });
      await servers.insert(bare);
      expect(await servers.get(A, bare.id)).toEqual(bare);
      expect((await servers.list(A)).map((s) => s.slug)).toEqual(["crm", "docs"]);
    });

    it("refuses a second server with the same slug in the company, but allows it in another", async () => {
      const { servers } = await open();
      await servers.insert(server());
      expect(await servers.insert(server({ id: "00000000-0000-4000-8000-0000000000d2" }))).toBe(
        "slug_taken",
      );
      expect(
        await servers.insert(server({ id: "00000000-0000-4000-8000-0000000000d3", companyId: B })),
      ).toBe("created");
    });

    it("updates the url, token, protocol and sync time", async () => {
      const { servers } = await open();
      await servers.insert(server());
      const changed = server({
        url: "https://mcp2.sos.example.com/mcp",
        sealedToken: null,
        protocolVersion: "2025-11-25",
        syncedAt: 9_000,
        updatedAt: 9_000,
      });
      await servers.update(changed);
      expect(await servers.get(A, SERVER)).toEqual(changed);
    });

    it("keeps the platform API key a server uses as its token, and clears it", async () => {
      const { servers, store } = await open();
      const keyId = "00000000-0000-4000-8000-0000000000b1";
      await store.saveKey({
        id: keyId,
        companyId: A,
        label: "SOS",
        prefix: "mk_live_",
        last4: "9fT2",
        keyHash: "sha-mcp",
        createdAt: 1_000,
        createdBy: "company",
      });
      await servers.insert(server({ apiKeyId: keyId }));
      expect(await servers.get(A, SERVER)).toEqual(server({ apiKeyId: keyId }));
      await servers.update(server({ apiKeyId: keyId, sealedToken: null, updatedAt: 3_000 }));
      expect(await servers.get(A, SERVER)).toMatchObject({ apiKeyId: keyId, sealedToken: null });
      await servers.update(server({ apiKeyId: null, updatedAt: 4_000 }));
      expect((await servers.get(A, SERVER))?.apiKeyId).toBeNull();
    });

    it("never shows or changes one company's servers from another", async () => {
      const { servers } = await open();
      await servers.insert(server());
      expect(await servers.list(B)).toEqual([]);
      expect(await servers.get(B, SERVER)).toBeUndefined();
      await servers.update(server({ companyId: B, url: "https://evil.example.com/mcp" }));
      await servers.delete(B, SERVER);
      expect((await servers.get(A, SERVER))?.url).toBe(server().url);
    });

    it("keeps a tool's skill with its server reference exactly", async () => {
      const { servers, skills } = await open();
      await servers.insert(server());
      expect(await skills.insert(tool())).toBe("created");
      expect(await skills.get(A, tool().id)).toEqual(tool());
      expect(await skills.findBySlug(A, "crm__get_customer")).toEqual(tool());
    });

    it("removes the server's skills with it, and nothing else", async () => {
      const { servers, skills } = await open();
      await servers.insert(server());
      await skills.insert(tool());
      const plain: SkillRecord = {
        id: "00000000-0000-4000-8000-0000000000e2",
        companyId: A,
        slug: "plain",
        description: "A signed webhook skill that has nothing to do with MCP.",
        url: "https://sos.example.com/hooks/plain",
        kind: "webhook",
        method: "POST",
        access: "write",
        auth: "none",
        confirm: false,
        inputSchema: tool().inputSchema,
        timeoutMs: 5_000,
        idempotent: false,
        enabled: true,
        version: 1,
        sealedSecret: "v1.s",
        createdAt: 1_000,
        updatedAt: 1_000,
      };
      await skills.insert(plain);
      await servers.delete(A, SERVER);
      expect(await servers.get(A, SERVER)).toBeUndefined();
      expect((await skills.list(A)).map((s) => s.slug)).toEqual(["plain"]);
    });
  });
}
