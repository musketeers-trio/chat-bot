import type { AppConfig, CompanyRecord } from "@chatbot/ports";
import {
  InMemoryConsoleStore,
  InMemorySkillRegistry,
  fakePasswordHasher,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import {
  createApp,
  createKey,
  createSkill,
  getApp,
  listApps,
  listKeys,
  listSkills,
  updateApp,
  updateSkill,
  type Actor,
  type ConsoleDeps,
} from "./index";

const ACME = "00000000-0000-4000-8000-0000000000c1";
const OTHER = "00000000-0000-4000-8000-0000000000c2";
const PENDING = "00000000-0000-4000-8000-0000000000c3";

const company = (id: string, over: Partial<CompanyRecord> = {}): CompanyRecord => ({
  id,
  name: id === ACME ? "Acme" : "Other",
  domain: "acme.co",
  adminEmail: "ana@acme.co",
  status: "approved",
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

const actor = (companyId = ACME): Actor => ({ userId: "u1", role: "company", companyId });
const staff: Actor = { userId: "s1", role: "super" };

const box = {
  seal: (plain: string, aad: string) => `sealed:${aad}:${String(plain.length)}`,
  open: () => "plain",
};

async function setup() {
  let n = 0;
  let now = 1_000;
  const store = new InMemoryConsoleStore();
  await store.saveCompany(company(ACME));
  await store.saveCompany(company(OTHER));
  await store.saveCompany(company(PENDING, { status: "pending" }));
  const deps: ConsoleDeps = {
    store,
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        n += 1;
        const secret = `mk_live_secret${String(n).padStart(20, "0")}`;
        return { secret, prefix: "mk_live_", last4: secret.slice(-4), keyHash: `h${secret}` };
      },
      hash: (s) => `h${s}`,
    },
    secrets: box,
    skills: {
      registry: new InMemorySkillRegistry(),
      secretGenerator: { generate: () => `whsec_fake${String((n += 1))}` },
      invoker: { invoke: () => Promise.reject(new Error("unused")) },
    },
    clock: { now: () => (now += 1) as never },
    ids: { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` },
  };
  return { deps, store };
}

const fieldsOf = (r: { ok: boolean; error?: { details?: unknown } }) =>
  r.ok ? undefined : r.error?.details;

describe("apps", () => {
  it("creates an app for the company with a trimmed name and an empty configuration", async () => {
    const { deps, store } = await setup();
    const r = await createApp(deps, actor(), { name: "  Tienda  " });
    expect(r.ok && r.value).toMatchObject({ companyId: ACME, name: "Tienda", config: {} });
    expect((await store.listLog(5)).map((l) => l.text)).toEqual(['Acme creó la app "Tienda"']);
  });

  it("refuses an empty or too long name, a company that is not active, and platform staff", async () => {
    const { deps } = await setup();
    expect(fieldsOf(await createApp(deps, actor(), { name: "  " }))).toEqual({ fields: ["name"] });
    expect(fieldsOf(await createApp(deps, actor(), { name: "x".repeat(61) }))).toEqual({
      fields: ["name"],
    });
    expect(fieldsOf(await createApp(deps, actor(PENDING), { name: "Tienda" }))).toEqual({
      fields: ["company"],
    });
    const byStaff = await createApp(deps, staff, { name: "Tienda" });
    expect(!byStaff.ok && byStaff.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("lists only the company's own apps, newest first; staff can list any company's", async () => {
    const { deps } = await setup();
    await createApp(deps, actor(), { name: "Tienda" });
    await createApp(deps, actor(), { name: "Soporte" });
    await createApp(deps, actor(OTHER), { name: "Ajena" });
    const own = await listApps(deps, actor());
    expect(own.ok && own.value.map((a) => a.name)).toEqual(["Soporte", "Tienda"]);
    const byStaff = await listApps(deps, staff, OTHER);
    expect(byStaff.ok && byStaff.value.map((a) => a.name)).toEqual(["Ajena"]);
  });

  it("answers 404 for another company's app, on read and on update", async () => {
    const { deps } = await setup();
    const made = await createApp(deps, actor(OTHER), { name: "Ajena" });
    if (!made.ok) throw new Error("setup");
    const read = await getApp(deps, actor(), made.value.id);
    expect(!read.ok && read.error.code).toBe("RESOURCE_NOT_FOUND");
    const changed = await updateApp(deps, actor(), made.value.id, { name: "Mía" });
    expect(!changed.ok && changed.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("renames an app and saves its configuration as a whole", async () => {
    const { deps, store } = await setup();
    const made = await createApp(deps, actor(), { name: "Tienda" });
    if (!made.ok) throw new Error("setup");
    const config: AppConfig = {
      ai: "openai",
      know: true,
      rules: true,
      skills: true,
      rulesSet: {
        onlyMyBusiness: true,
        noPrices: true,
        handoff: false,
        hidePersonalData: true,
        extra: "Habla de usted.",
      },
      sources: ["web-1"],
      layout: { pos: { app: { x: 1, y: 2 } }, lv: 2 },
    };
    const r = await updateApp(deps, actor(), made.value.id, { name: "Tienda online", config });
    expect(r.ok && r.value).toEqual({ ...made.value, name: "Tienda online", config });
    expect(await store.getApp(ACME, made.value.id)).toEqual(r.ok ? r.value : undefined);
    const only = await updateApp(deps, actor(), made.value.id, { config: { ai: null } });
    expect(only.ok && only.value).toEqual({
      ...made.value,
      name: "Tienda online",
      config: { ai: null },
    });
    expect((await store.listLog(1)).map((l) => l.text)).toEqual([
      'Acme actualizó la app "Tienda online"',
    ]);
  });

  it.each([
    [{ ai: "musk" }, "config.ai"],
    [{ know: "yes" }, "config.know"],
    [{ rulesSet: { onlyMyBusiness: true } }, "config.rulesSet"],
    [
      {
        rulesSet: {
          onlyMyBusiness: true,
          noPrices: true,
          handoff: true,
          hidePersonalData: true,
          extra: "x".repeat(1_001),
        },
      },
      "config.rulesSet",
    ],
    [{ sources: ["ok", 3] }, "config.sources"],
    [{ sources: Array.from({ length: 101 }, (_, i) => `s${String(i)}`) }, "config.sources"],
    [{ layout: [1, 2] }, "config.layout"],
    [{ layout: { big: "x".repeat(20_000) } }, "config.layout"],
    [{ other: 1 }, "config"],
  ])("refuses the configuration %j (%s)", async (config, field) => {
    const { deps } = await setup();
    const made = await createApp(deps, actor(), { name: "Tienda" });
    if (!made.ok) throw new Error("setup");
    const r = await updateApp(deps, actor(), made.value.id, { config });
    expect(fieldsOf(r)).toEqual({ fields: [field] });
  });
});

describe("keys and skills inside an app", () => {
  it("creates a key in an app; without an app it stays as before; another company's app is 404", async () => {
    const { deps } = await setup();
    const app = await createApp(deps, actor(), { name: "Tienda" });
    const other = await createApp(deps, actor(OTHER), { name: "Ajena" });
    if (!app.ok || !other.ok) throw new Error("setup");
    const inApp = await createKey(deps, actor(), {
      companyId: ACME,
      label: "Producción",
      appId: app.value.id,
    });
    expect(inApp.ok && inApp.value.key.appId).toBe(app.value.id);
    const loose = await createKey(deps, actor(), { companyId: ACME, label: "Suelta" });
    expect(loose.ok && "appId" in loose.value.key).toBe(false);
    const foreign = await createKey(deps, actor(), {
      companyId: ACME,
      label: "x",
      appId: other.value.id,
    });
    expect(!foreign.ok && foreign.error.code).toBe("RESOURCE_NOT_FOUND");
    const keys = await listKeys(deps, actor());
    expect(keys.ok && keys.value).toHaveLength(2);
  });

  const schema = {
    type: "object",
    additionalProperties: false,
    properties: { address: { type: "string" } },
    required: ["address"],
  };
  const good = {
    slug: "crear_servicio",
    description: "Crea un servicio. Úsala cuando la persona pida una grúa y dé su dirección.",
    url: "https://sos.example.com/hooks/crear",
    inputSchema: schema,
  };

  it("creates a skill in an app with its rule, lists by app, and an edit changes the rule only", async () => {
    const { deps } = await setup();
    const tienda = await createApp(deps, actor(), { name: "Tienda" });
    const soporte = await createApp(deps, actor(), { name: "Soporte" });
    if (!tienda.ok || !soporte.ok) throw new Error("setup");
    const made = await createSkill(deps, actor(), {
      ...good,
      appId: tienda.value.id,
      rule: "  Pide el número de pedido.  ",
    });
    expect(made.ok && made.value.skill).toMatchObject({
      appId: tienda.value.id,
      rule: "Pide el número de pedido.",
    });
    await createSkill(deps, actor(), { ...good, slug: "otra", appId: soporte.value.id });
    const inTienda = await listSkills(deps, actor(), tienda.value.id);
    expect(inTienda.ok && inTienda.value.map((s) => s.slug)).toEqual(["crear_servicio"]);
    const all = await listSkills(deps, actor());
    expect(all.ok && all.value.map((s) => s.slug)).toEqual(["crear_servicio", "otra"]);
    if (!made.ok) throw new Error("setup");
    const edited = await updateSkill(deps, actor(), made.value.skill.id, { rule: "" });
    expect(edited.ok && edited.value.skill.appId).toBe(tienda.value.id);
    expect(edited.ok && "rule" in edited.value.skill).toBe(false);
    // An edit of something else keeps the rule.
    await updateSkill(deps, actor(), made.value.skill.id, { rule: "Solo de día." });
    const kept = await updateSkill(deps, actor(), made.value.skill.id, { enabled: false });
    expect(kept.ok && kept.value.skill.rule).toBe("Solo de día.");
  });

  it("refuses a skill in another company's app and a rule that is too long", async () => {
    const { deps } = await setup();
    const other = await createApp(deps, actor(OTHER), { name: "Ajena" });
    if (!other.ok) throw new Error("setup");
    const foreign = await createSkill(deps, actor(), { ...good, appId: other.value.id });
    expect(!foreign.ok && foreign.error.code).toBe("RESOURCE_NOT_FOUND");
    const long = await createSkill(deps, actor(), { ...good, rule: "x".repeat(1_001) });
    expect(fieldsOf(long)).toEqual({ fields: ["rule"] });
  });
});
