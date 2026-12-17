import { afterEach, describe, expect, it } from "vitest";

import type {
  ApiKeyRecord,
  AppRecord,
  CompanyRecord,
  ConsoleStore,
  EmbedConfigRecord,
  EndUserTokenRecord,
  UserRecord,
} from "../console";

export interface ConsoleStoreHarness {
  readonly store: ConsoleStore;
  close(): Promise<void> | void;
}

const company = (over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  id: "00000000-0000-4000-8000-0000000000c1",
  name: "Acme",
  domain: "acme.co",
  adminEmail: "ana@acme.co",
  status: "pending",
  createdAt: 1_000,
  cap: { rpm: 300, monthlyTokens: 2_000_000 },
  limits: { rpm: 60, monthlyTokens: 500_000 },
  rules: {
    onlyMyBusiness: false,
    noPrices: false,
    handoff: false,
    hidePersonalData: false,
    extra: "",
  },
  byok: null,
  ...over,
});

const user = (over: Partial<UserRecord> = {}): UserRecord => ({
  id: "00000000-0000-4000-8000-0000000000a1",
  email: "ana@acme.co",
  passwordHash: "hash-1",
  role: "company",
  companyId: "00000000-0000-4000-8000-0000000000c1",
  createdAt: 1_000,
  ...over,
});

const key = (over: Partial<ApiKeyRecord> = {}): ApiKeyRecord => ({
  id: "00000000-0000-4000-8000-0000000000b1",
  companyId: "00000000-0000-4000-8000-0000000000c1",
  label: "Production",
  prefix: "mk_live_",
  last4: "9fT2",
  keyHash: "sha-1",
  createdAt: 2_000,
  createdBy: "super",
  ...over,
});

/** Behaviour every `ConsoleStore` must have. */
export function consoleStoreContract(
  name: string,
  create: () => Promise<ConsoleStoreHarness>,
): void {
  describe(`ConsoleStore contract: ${name}`, () => {
    let harness: ConsoleStoreHarness | undefined;
    const open = async (): Promise<ConsoleStore> => {
      harness = await create();
      return harness.store;
    };
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    it("creates a company and its admin together and finds the user by email, any case", async () => {
      const store = await open();
      expect(await store.createCompanyAccount(company(), user())).toBe("created");
      expect(await store.findUserByEmail("ANA@Acme.co")).toEqual(user());
      expect(await store.findUserById(user().id)).toEqual(user());
      expect(await store.getCompany(company().id)).toEqual(company());
    });

    it("refuses a second account with the same email (any case) and keeps the first intact", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      const again = await store.createCompanyAccount(
        company({ id: "00000000-0000-4000-8000-0000000000c2", name: "Other" }),
        user({ id: "00000000-0000-4000-8000-0000000000a2", email: "ANA@acme.co" }),
      );
      expect(again).toBe("email_taken");
      expect(await store.listCompanies()).toHaveLength(1);
    });

    it("creates a platform user without a company", async () => {
      const store = await open();
      const staff: UserRecord = {
        id: "00000000-0000-4000-8000-0000000000a9",
        email: "root@musk.ai",
        passwordHash: "hash-9",
        role: "super",
        createdAt: 1_000,
      };
      expect(await store.createUser(staff)).toBe("created");
      expect(await store.findUserByEmail("root@musk.ai")).toEqual(staff);
      expect(await store.createUser(staff)).toBe("email_taken");
    });

    it("lists every account newest first and keeps password and disabled state on update", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      const staff: UserRecord = {
        id: "00000000-0000-4000-8000-0000000000a9",
        email: "root@musk.ai",
        passwordHash: "hash-9",
        role: "super",
        createdAt: 5_000,
      };
      await store.createUser(staff);
      expect((await store.listUsers()).map((u) => u.email)).toEqual([
        "root@musk.ai",
        "ana@acme.co",
      ]);

      await store.updateUser({ ...staff, passwordHash: "hash-new", disabledAt: 7_000 });
      const changed = await store.findUserById(staff.id);
      expect([changed?.passwordHash, changed?.disabledAt]).toEqual(["hash-new", 7_000]);
      expect(changed?.email).toBe("root@musk.ai");

      await store.updateUser({ ...staff, passwordHash: "hash-new" });
      expect((await store.findUserById(staff.id))?.disabledAt).toBeUndefined();
      // An unknown id changes nothing.
      await store.updateUser({ ...staff, id: "00000000-0000-4000-8000-0000000000ff" });
      expect(await store.listUsers()).toHaveLength(2);
    });

    it("keeps the sealed provider key apart from the company, and removes it on request", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      expect(await store.getByokSecret(company().id)).toBeUndefined();
      await store.saveByokSecret(company().id, "v1.sealed-blob");
      expect(await store.getByokSecret(company().id)).toBe("v1.sealed-blob");
      // Saving the company again never touches (or exposes) the key.
      await store.saveCompany(company({ status: "approved" }));
      expect(await store.getByokSecret(company().id)).toBe("v1.sealed-blob");
      expect(JSON.stringify(await store.getCompany(company().id))).not.toContain("sealed-blob");
      await store.saveByokSecret(company().id, "v1.second");
      expect(await store.getByokSecret(company().id)).toBe("v1.second");
      await store.saveByokSecret(company().id, null);
      expect(await store.getByokSecret(company().id)).toBeUndefined();
      expect(await store.getByokSecret("00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
    });

    it("returns undefined for unknown users, companies and keys", async () => {
      const store = await open();
      expect(await store.findUserByEmail("nobody@x.co")).toBeUndefined();
      expect(await store.findUserById("00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
      expect(await store.getCompany("00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
      expect(await store.getKey("00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
      expect(await store.getSettings("00000000-0000-4000-8000-0000000000ff")).toBeUndefined();
    });

    it("replaces a company on save, optional fields included, and lists newest first", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      await store.saveCompany(
        company({
          status: "approved",
          decidedAt: 5_000,
          notice: "approved",
          byok: { provider: "google", model: "gemini-3-flash", last4: "abcd", updatedAt: 6_000 },
        }),
      );
      const saved = await store.getCompany(company().id);
      expect(saved?.status).toBe("approved");
      expect(saved?.decidedAt).toBe(5_000);
      expect(saved?.byok?.last4).toBe("abcd");
      await store.saveCompany(company({ status: "rejected", reason: "No domain" }));
      const rejected = await store.getCompany(company().id);
      expect(rejected?.reason).toBe("No domain");
      expect(rejected?.decidedAt).toBeUndefined();
      expect(rejected?.byok).toBeNull();

      await store.createCompanyAccount(
        company({ id: "00000000-0000-4000-8000-0000000000c2", createdAt: 9_000 }),
        user({
          id: "00000000-0000-4000-8000-0000000000a2",
          email: "b@b.co",
          companyId: "00000000-0000-4000-8000-0000000000c2",
        }),
      );
      expect((await store.listCompanies()).map((c) => c.createdAt)).toEqual([9_000, 1_000]);
    });

    it("stores keys, filters by company, finds by hash and keeps revoked ones", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      await store.saveKey(key());
      await store.saveKey(
        key({ id: "00000000-0000-4000-8000-0000000000b2", keyHash: "sha-2", createdAt: 3_000 }),
      );
      await store.saveKey(key({ id: "00000000-0000-4000-8000-0000000000b1", revokedAt: 4_000 }));
      expect((await store.listKeys(company().id)).map((k) => k.keyHash)).toEqual([
        "sha-2",
        "sha-1",
      ]);
      expect(await store.listKeys("00000000-0000-4000-8000-0000000000c9")).toEqual([]);
      expect((await store.findKeyByHash("sha-1"))?.revokedAt).toBe(4_000);
      expect(await store.findKeyByHash("nope")).toBeUndefined();
      expect((await store.getKey("00000000-0000-4000-8000-0000000000b2"))?.label).toBe(
        "Production",
      );
    });

    it("keeps an append-only log, newest first, capped by the limit", async () => {
      const store = await open();
      await store.appendLog({ id: "00000000-0000-4000-8000-0000000000d1", at: 1, text: "first" });
      await store.appendLog({ id: "00000000-0000-4000-8000-0000000000d2", at: 3, text: "third" });
      await store.appendLog({ id: "00000000-0000-4000-8000-0000000000d3", at: 2, text: "second" });
      expect((await store.listLog(2)).map((l) => l.text)).toEqual(["third", "second"]);
    });

    describe("end-user tokens", () => {
      const token = (over: Partial<EndUserTokenRecord> = {}): EndUserTokenRecord => ({
        id: "00000000-0000-4000-8000-0000000000e1",
        companyId: company().id,
        externalId: "cust-42",
        kind: "identified",
        attributes: { plan: "pro", seats: 3, vip: true },
        tokenHash: "eu-sha-1",
        createdAt: 5_000,
        expiresAt: 5_000 + 900_000,
        ...over,
      });

      it("finds a token by the hash of its secret, with its attributes, and knows no other", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.saveEndUserToken(token());
        expect(await store.findEndUserTokenByHash("eu-sha-1")).toEqual(token());
        expect(await store.findEndUserTokenByHash("nope")).toBeUndefined();
      });

      it("revokes only the tokens of that person in that company", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.createCompanyAccount(
          company({
            id: "00000000-0000-4000-8000-0000000000c2",
            name: "Other",
            adminEmail: "o@o.co",
          }),
          user({
            id: "00000000-0000-4000-8000-0000000000a2",
            email: "o@o.co",
            companyId: "00000000-0000-4000-8000-0000000000c2",
          }),
        );
        await store.saveEndUserToken(token());
        await store.saveEndUserToken(
          token({
            id: "00000000-0000-4000-8000-0000000000e2",
            tokenHash: "eu-sha-2",
            externalId: "cust-7",
          }),
        );
        await store.saveEndUserToken(
          token({
            id: "00000000-0000-4000-8000-0000000000e3",
            tokenHash: "eu-sha-3",
            companyId: "00000000-0000-4000-8000-0000000000c2",
          }),
        );
        await store.revokeEndUserTokens(company().id, "cust-42", 6_000);
        expect((await store.findEndUserTokenByHash("eu-sha-1"))?.revokedAt).toBe(6_000);
        expect((await store.findEndUserTokenByHash("eu-sha-2"))?.revokedAt).toBeUndefined();
        expect((await store.findEndUserTokenByHash("eu-sha-3"))?.revokedAt).toBeUndefined();
      });
    });

    describe("apps", () => {
      const other = () =>
        company({
          id: "00000000-0000-4000-8000-0000000000c2",
          name: "Other",
          adminEmail: "o@o.co",
        });
      const otherUser = () =>
        user({
          id: "00000000-0000-4000-8000-0000000000a2",
          email: "o@o.co",
          companyId: "00000000-0000-4000-8000-0000000000c2",
        });
      const app = (over: Partial<AppRecord> = {}): AppRecord => ({
        id: "00000000-0000-4000-8000-0000000000d1",
        companyId: company().id,
        name: "Tienda",
        createdAt: 2_000,
        config: {},
        ...over,
      });

      it("has none until one is saved, lists them newest first and renames on save", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        expect(await store.listApps(company().id)).toEqual([]);
        await store.saveApp(app());
        await store.saveApp(
          app({ id: "00000000-0000-4000-8000-0000000000d2", name: "Soporte", createdAt: 3_000 }),
        );
        const config = {
          ai: "anthropic",
          know: true,
          rules: true,
          skills: false,
          rulesSet: {
            onlyMyBusiness: true,
            noPrices: false,
            handoff: true,
            hidePersonalData: true,
            extra: "Habla de usted.",
          },
          sources: ["web-1", "docs-2"],
          layout: { pos: { app: { x: 10, y: 20 } }, lv: 2 },
        } as const;
        await store.saveApp(app({ name: "Tienda online", config }));
        expect(await store.listApps(company().id)).toEqual([
          app({ id: "00000000-0000-4000-8000-0000000000d2", name: "Soporte", createdAt: 3_000 }),
          app({ name: "Tienda online", config }),
        ]);
        expect(await store.getApp(company().id, app().id)).toEqual(
          app({ name: "Tienda online", config }),
        );
        expect(
          await store.getApp(company().id, "00000000-0000-4000-8000-0000000000df"),
        ).toBeUndefined();
      });

      it("finds no app for an id that is not one, instead of failing", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        expect(await store.getApp(company().id, "not-a-uuid")).toBeUndefined();
        expect(await store.getApp(company().id, "")).toBeUndefined();
      });

      it("never shows one company's apps to another", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.createCompanyAccount(other(), otherUser());
        await store.saveApp(app());
        expect(await store.listApps(other().id)).toEqual([]);
        expect(await store.getApp(other().id, app().id)).toBeUndefined();
      });

      it("does not let another company overwrite an app with the same id", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.createCompanyAccount(other(), otherUser());
        await store.saveApp(app());
        await store.saveApp(app({ companyId: other().id, name: "Ajena" }));
        expect(await store.getApp(company().id, app().id)).toEqual(app());
        expect(await store.getApp(other().id, app().id)).toBeUndefined();
      });

      it("keeps the app a key belongs to, and a key without one stays without one", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.saveApp(app());
        await store.saveKey(key({ appId: app().id }));
        await store.saveKey(key({ id: "00000000-0000-4000-8000-0000000000b2", keyHash: "sha-2" }));
        expect(await store.getKey(key().id)).toEqual(key({ appId: app().id }));
        expect(await store.findKeyByHash("sha-1")).toEqual(key({ appId: app().id }));
        expect(await store.getKey("00000000-0000-4000-8000-0000000000b2")).toEqual(
          key({ id: "00000000-0000-4000-8000-0000000000b2", keyHash: "sha-2" }),
        );
        // Revoking a key keeps its app (a key never moves to another app).
        await store.saveKey(key({ appId: app().id, revokedAt: 5_000 }));
        expect(await store.getKey(key().id)).toEqual(key({ appId: app().id, revokedAt: 5_000 }));
        expect(await store.getApp(company().id, app().id)).toEqual(app());
      });
    });

    describe("embed configuration", () => {
      const other = () =>
        company({
          id: "00000000-0000-4000-8000-0000000000c2",
          name: "Other",
          adminEmail: "o@o.co",
        });
      const otherUser = () =>
        user({
          id: "00000000-0000-4000-8000-0000000000a2",
          email: "o@o.co",
          companyId: "00000000-0000-4000-8000-0000000000c2",
        });
      const config = (over: Partial<EmbedConfigRecord> = {}): EmbedConfigRecord => ({
        companyId: company().id,
        theme: "dark",
        greeting: "Hola, ¿en qué te ayudo?",
        allowedOrigins: ["https://app.acme.co", "https://acme.co:8443"],
        updatedAt: 7_000,
        ...over,
      });

      it("has none until the company saves one, then replaces it as a whole", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        expect(await store.getEmbedConfig(company().id)).toBeUndefined();
        await store.saveEmbedConfig(config());
        expect(await store.getEmbedConfig(company().id)).toEqual(config());
        await store.saveEmbedConfig(config({ allowedOrigins: [], greeting: "", updatedAt: 8_000 }));
        expect(await store.getEmbedConfig(company().id)).toEqual(
          config({ allowedOrigins: [], greeting: "", updatedAt: 8_000 }),
        );
      });

      it("keeps each company's configuration apart", async () => {
        const store = await open();
        await store.createCompanyAccount(company(), user());
        await store.createCompanyAccount(other(), otherUser());
        await store.saveEmbedConfig(config());
        expect(await store.getEmbedConfig(other().id)).toBeUndefined();
      });

      it("says whether an origin is listed by an approved company, matching it exactly", async () => {
        const store = await open();
        await store.createCompanyAccount(company({ status: "approved" }), user());
        await store.createCompanyAccount(other(), otherUser());
        await store.saveEmbedConfig(config());
        await store.saveEmbedConfig(
          config({ companyId: other().id, allowedOrigins: ["https://pending.example"] }),
        );
        expect(await store.isEmbedOriginListed("https://app.acme.co")).toBe(true);
        expect(await store.isEmbedOriginListed("https://acme.co:8443")).toBe(true);
        // Not exact: other port, other scheme, a parent or a look-alike host, another case.
        expect(await store.isEmbedOriginListed("https://acme.co")).toBe(false);
        expect(await store.isEmbedOriginListed("http://app.acme.co")).toBe(false);
        expect(await store.isEmbedOriginListed("https://app.acme.co.evil.test")).toBe(false);
        expect(await store.isEmbedOriginListed("https://APP.acme.co")).toBe(false);
        expect(await store.isEmbedOriginListed("https://app.acme.co%")).toBe(false);
        // A company that is not approved does not count.
        expect(await store.isEmbedOriginListed("https://pending.example")).toBe(false);
      });
    });

    it("saves settings per user and overwrites them", async () => {
      const store = await open();
      await store.createCompanyAccount(company(), user());
      await store.saveSettings(user().id, { tone: "calmado" });
      await store.saveSettings(user().id, { tone: "cercano", accent: "#1951fc" });
      expect(await store.getSettings(user().id)).toEqual({ tone: "cercano", accent: "#1951fc" });
    });
  });
}
