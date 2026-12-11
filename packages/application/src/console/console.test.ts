import { DEFAULT_PROVIDER_CATALOG } from "@chatbot/ports";
import type {
  ListModelsResult,
  ProbeResult,
  ProviderProbe,
  SkillInvocation,
  SkillInvocationResult,
} from "@chatbot/ports";
import {
  InMemoryConsoleStore,
  InMemorySkillRegistry,
  fakePasswordHasher,
} from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import {
  acknowledgeNotice,
  createSkill,
  deleteSkill,
  listSkills,
  rotateSkillSecret,
  testSkill,
  updateSkill,
  changeOwnPassword,
  createStaff,
  listUsers,
  readByokSecret,
  resetPassword,
  setUserDisabled,
  approveCompany,
  createKey,
  createSuperUser,
  getOwnCompany,
  listCompanies,
  listKeys,
  listLog,
  login,
  reactivateCompany,
  registerCompany,
  rejectCompany,
  removeByok,
  resubmitCompany,
  revokeKey,
  checkByokModels,
  listProviders,
  saveByok,
  testByok,
  saveRules,
  saveSettings,
  setCap,
  suspendCompany,
  type Actor,
  type ConsoleDeps,
} from "./index";

/** Reversible stand-in for the real cipher: it keeps the owner binding but hides the text. */
const shift = (text: string, by: number): string =>
  Array.from(text, (c) => String.fromCharCode(c.charCodeAt(0) + by)).join("");
const fakeSecretBox = {
  seal: (plain: string, aad: string): string =>
    `sealed:${aad}:${encodeURIComponent(shift(plain, 1))}`,
  open: (sealed: string, aad: string): string => {
    const [, owner, body] = sealed.split(":");
    if (owner !== aad) throw new Error("wrong owner");
    return shift(decodeURIComponent(body ?? ""), -1);
  },
};

const fakeHash = (secret: string): string => `hash:${Array.from(secret).reverse().join("")}`;

const GOOGLE_MODELS = [
  ...(DEFAULT_PROVIDER_CATALOG.find((p) => p.provider === "google")?.models ?? []),
];

const invocations: SkillInvocation[] = [];
const okInvocation = (): SkillInvocationResult => ({
  outcome: { ok: true, data: { id: 7 } },
  status: 201,
  durationMs: 12,
  excerpt: '{"id":7}',
});
let nextInvocation = okInvocation;

function setup() {
  let n = 0;
  invocations.length = 0;
  nextInvocation = okInvocation;
  let now = 1_000;
  const store = new InMemoryConsoleStore();
  const deps: ConsoleDeps = {
    store,
    hasher: fakePasswordHasher,
    minter: {
      mint: () => {
        n += 1;
        const secret = `mk_live_secret${String(n).padStart(20, "0")}`;
        return { secret, prefix: "mk_live_", last4: secret.slice(-4), keyHash: fakeHash(secret) };
      },
      hash: fakeHash,
    },
    secrets: fakeSecretBox,
    skills: {
      registry: new InMemorySkillRegistry(),
      secretGenerator: { generate: () => `whsec_fake${String((n += 1))}` },
      invoker: {
        invoke: (call: SkillInvocation): Promise<SkillInvocationResult> => {
          invocations.push(call);
          return Promise.resolve(nextInvocation());
        },
      },
    },
    clock: { now: () => (now += 1) as never },
    ids: { next: () => `00000000-0000-4000-8000-${String((n += 1)).padStart(12, "0")}` },
  };
  return { deps, store };
}

const actorOf = (user: { id: string; role: "super" | "company"; companyId?: string }): Actor => ({
  userId: user.id,
  role: user.role,
  ...(user.companyId === undefined ? {} : { companyId: user.companyId }),
});

async function world() {
  const { deps, store } = setup();
  const ana = await registerCompany(deps, {
    company: "Acme",
    email: "ana@acme.co",
    password: "password-1",
  });
  const leo = await registerCompany(deps, {
    company: "Nubex",
    email: "leo@nubex.io",
    password: "password-2",
  });
  const root = await createSuperUser(deps, { email: "root@musk.ai", password: "password-3" });
  if (
    !ana.ok ||
    !leo.ok ||
    !root.ok ||
    ana.value.company === undefined ||
    leo.value.company === undefined
  ) {
    throw new Error("setup failed");
  }
  return {
    deps,
    store,
    ana: actorOf(ana.value.user),
    leo: actorOf(leo.value.user),
    root: actorOf(root.value),
    acme: ana.value.company.id,
    nubex: leo.value.company.id,
  };
}

describe("registration and login", () => {
  it("creates a pending company with its admin and logs the request", async () => {
    const { deps, store } = setup();
    const r = await registerCompany(deps, {
      company: " Acme ",
      email: " Ana@Acme.co ",
      password: "password-1",
    });
    expect(r.ok && r.value.company).toMatchObject({
      name: "Acme",
      domain: "acme.co",
      status: "pending",
      adminEmail: "Ana@Acme.co",
    });
    expect(r.ok && r.value.user).toMatchObject({ role: "company", email: "Ana@Acme.co" });
    expect((await store.listLog(5)).map((l) => l.text)).toEqual(["Acme pidió acceso"]);
  });

  it("rejects bad input with the failing field, and stores nothing", async () => {
    const { deps, store } = setup();
    const cases: [Partial<{ company: string; email: string; password: string }>, string][] = [
      [{ email: "nope" }, "email"],
      [{ password: "short" }, "password"],
      [{ password: "x".repeat(129) }, "password"],
      [{ company: "A" }, "company"],
    ];
    for (const [patch, field] of cases) {
      const r = await registerCompany(deps, {
        company: "Acme",
        email: "a@b.co",
        password: "password-1",
        ...patch,
      });
      expect(!r.ok && r.error).toMatchObject({
        code: "VALIDATION_FAILED",
        details: { fields: [field] },
      });
    }
    expect(await store.listCompanies()).toEqual([]);
  });

  it("answers CONFLICT for a taken email, in any case", async () => {
    const { deps } = setup();
    await registerCompany(deps, { company: "Acme", email: "ana@acme.co", password: "password-1" });
    const again = await registerCompany(deps, {
      company: "Other",
      email: "ANA@acme.co",
      password: "password-9",
    });
    expect(!again.ok && again.error.code).toBe("CONFLICT");
  });

  it("logs in with the right password and returns the company", async () => {
    const { deps } = setup();
    await registerCompany(deps, { company: "Acme", email: "ana@acme.co", password: "password-1" });
    const r = await login(deps, { email: "ANA@acme.co", password: "password-1" });
    expect(r.ok && r.value.company?.name).toBe("Acme");
  });

  it("gives the same answer for a wrong password and an unknown email", async () => {
    const { deps } = setup();
    await registerCompany(deps, { company: "Acme", email: "ana@acme.co", password: "password-1" });
    const wrong = await login(deps, { email: "ana@acme.co", password: "password-X" });
    const unknown = await login(deps, { email: "ghost@acme.co", password: "password-1" });
    const huge = await login(deps, { email: "ana@acme.co", password: "x".repeat(5_000) });
    for (const r of [wrong, unknown, huge])
      expect(!r.ok && r.error).toMatchObject({
        code: "UNAUTHENTICATED",
        message: "Correo o contraseña incorrectos.",
      });
    expect(wrong).toEqual(unknown);
  });

  it("creates platform staff without a company, once per email", async () => {
    const { deps, store } = setup();
    const a = await createSuperUser(deps, { email: "root@musk.ai", password: "password-3" });
    expect(a.ok && a.value).toMatchObject({ role: "super" });
    expect(a.ok && a.value.companyId).toBeUndefined();
    const b = await createSuperUser(deps, { email: "root@musk.ai", password: "password-3" });
    expect(!b.ok && b.error.code).toBe("CONFLICT");
    expect(await store.findUserByEmail("root@musk.ai")).toBeDefined();
  });
});

describe("platform team decisions", () => {
  it("only staff list companies and the log; a company user gets a 404", async () => {
    const w = await world();
    expect((await listCompanies(w.deps, w.root)).ok).toBe(true);
    expect((await listLog(w.deps, w.root)).ok).toBe(true);
    for (const r of [
      await listCompanies(w.deps, w.ana),
      await listLog(w.deps, w.ana),
      await approveCompany(w.deps, w.ana, w.acme),
    ]) {
      expect(!r.ok && r.error.code).toBe("RESOURCE_NOT_FOUND");
    }
  });

  it("approves with a ceiling, clamps limits under it, and sets the notice", async () => {
    const w = await world();
    const r = await approveCompany(w.deps, w.root, w.acme, {
      cap: { rpm: 30, monthlyTokens: 100_000 },
    });
    expect(r.ok && r.value).toMatchObject({
      status: "approved",
      notice: "approved",
      cap: { rpm: 30, monthlyTokens: 100_000 },
      limits: { rpm: 30, monthlyTokens: 100_000 },
    });
    expect(r.ok && r.value.decidedAt).toBeGreaterThan(0);
    expect(
      (await approveCompany(w.deps, w.root, w.acme, { cap: { rpm: 0, monthlyTokens: 1 } })).ok,
    ).toBe(false);
  });

  it("rejects and suspends with a reason, reactivates, and logs each decision", async () => {
    const w = await world();
    const rej = await rejectCompany(w.deps, w.root, w.nubex, "  No domain  ");
    expect(rej.ok && rej.value).toMatchObject({ status: "rejected", reason: "No domain" });
    await approveCompany(w.deps, w.root, w.acme);
    const sus = await suspendCompany(w.deps, w.root, w.acme, "Over limit");
    expect(sus.ok && sus.value).toMatchObject({ status: "suspended", reason: "Over limit" });
    const back = await reactivateCompany(w.deps, w.root, w.acme);
    expect(back.ok && back.value).toMatchObject({ status: "approved", notice: "reactivated" });
    expect(back.ok && back.value.reason).toBeUndefined();
    const texts = (await w.store.listLog(20)).map((l) => l.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        "Rechazaste a Nubex",
        "Aprobaste a Acme",
        "Suspendiste a Acme",
        "Reactivaste a Acme",
      ]),
    );
    expect((await rejectCompany(w.deps, w.root, w.nubex, "x".repeat(301))).ok).toBe(false);
  });

  it("answers 404 for an unknown company", async () => {
    const w = await world();
    const r = await approveCompany(w.deps, w.root, "00000000-0000-4000-8000-0000000000ff");
    expect(!r.ok && r.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("lowering the ceiling pulls the company's limits down with it", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    const r = await setCap(w.deps, w.root, w.acme, { rpm: 10, monthlyTokens: 1_000 });
    expect(r.ok && r.value.limits).toEqual({ rpm: 10, monthlyTokens: 1_000 });
  });
});

describe("company actions", () => {
  it("cannot do anything that needs approval before being approved", async () => {
    const w = await world();
    const rules = {
      rules: {
        onlyMyBusiness: true,
        noPrices: false,
        handoff: false,
        hidePersonalData: false,
        extra: "",
      },
      limits: { rpm: 5, monthlyTokens: 5 },
    };
    for (const r of [
      await saveRules(w.deps, w.ana, rules),
      await saveByok(w.deps, w.ana, {
        provider: "google",
        model: "gemini-3-flash",
        secret: "abcdefgh1234",
      }),
      await createKey(w.deps, w.ana, { companyId: w.acme, label: "x" }),
    ]) {
      expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
    }
  });

  it("saves rules and keeps limits under the platform ceiling", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme, { cap: { rpm: 100, monthlyTokens: 1_000 } });
    const r = await saveRules(w.deps, w.ana, {
      rules: {
        onlyMyBusiness: true,
        noPrices: true,
        handoff: false,
        hidePersonalData: true,
        extra: "Be brief",
      },
      limits: { rpm: 999, monthlyTokens: 500 },
    });
    expect(r.ok && r.value).toMatchObject({
      rules: { onlyMyBusiness: true, extra: "Be brief" },
      limits: { rpm: 100, monthlyTokens: 500 },
    });
    const bad = await saveRules(w.deps, w.ana, {
      rules: {
        onlyMyBusiness: "yes" as never,
        noPrices: false,
        handoff: false,
        hidePersonalData: false,
        extra: "",
      },
      limits: { rpm: 1, monthlyTokens: 1 },
    });
    expect(bad.ok).toBe(false);
  });

  it("stores only the last four characters of the provider key, never the key", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    const r = await saveByok(w.deps, w.ana, {
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      secret: " sk-ant-SECRET-k3Qa ",
    });
    expect(r.ok && r.value.byok).toMatchObject({
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      last4: "k3Qa",
    });
    expect(JSON.stringify(await w.store.getCompany(w.acme))).not.toContain("SECRET");
    expect(
      (
        await saveByok(w.deps, w.ana, {
          provider: "x" as never,
          model: "m",
          secret: "abcdefgh1234",
        })
      ).ok,
    ).toBe(false);
    const gone = await removeByok(w.deps, w.ana);
    expect(gone.ok && gone.value.byok).toBeNull();
  });

  it("a rejected company can ask again; any other state cannot", async () => {
    const w = await world();
    expect((await resubmitCompany(w.deps, w.ana)).ok).toBe(false);
    await rejectCompany(w.deps, w.root, w.acme, "No domain");
    const r = await resubmitCompany(w.deps, w.ana);
    expect(r.ok && r.value.status).toBe("pending");
    expect(r.ok && r.value.reason).toBeUndefined();
  });

  it("acknowledging clears the one-time notice", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    expect((await getOwnCompany(w.deps, w.ana)).ok && (await getOwnCompany(w.deps, w.ana)).ok).toBe(
      true,
    );
    const r = await acknowledgeNotice(w.deps, w.ana);
    expect(r.ok && r.value.notice).toBeUndefined();
    expect((await getOwnCompany(w.deps, w.root)).ok).toBe(false);
  });
});

describe("platform API keys", () => {
  it("shows the secret once, stores only its hash and last four", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    const r = await createKey(w.deps, w.ana, { companyId: w.acme, label: "  Production " });
    expect(r.ok && r.value.secret).toMatch(/^mk_live_/);
    const stored = JSON.stringify(await w.store.listKeys(w.acme));
    expect(stored).not.toContain(r.ok ? r.value.secret : "");
    expect(r.ok && r.value.key).toMatchObject({
      label: "Production",
      createdBy: "company",
      companyId: w.acme,
    });
  });

  it("scopes keys: a company sees and revokes only its own, staff see all", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    await approveCompany(w.deps, w.root, w.nubex);
    const mine = await createKey(w.deps, w.ana, { companyId: w.acme, label: "a" });
    const theirs = await createKey(w.deps, w.leo, { companyId: w.nubex, label: "b" });
    if (!mine.ok || !theirs.ok) throw new Error("setup failed");

    const cross = await createKey(w.deps, w.ana, { companyId: w.nubex, label: "evil" });
    expect(!cross.ok && cross.error.code).toBe("RESOURCE_NOT_FOUND");
    const steal = await revokeKey(w.deps, w.ana, theirs.value.key.id);
    expect(!steal.ok && steal.error.code).toBe("RESOURCE_NOT_FOUND");
    expect((await w.store.getKey(theirs.value.key.id))?.revokedAt).toBeUndefined();

    const own = await listKeys(w.deps, w.ana);
    expect(own.ok && own.value.map((k) => k.id)).toEqual([mine.value.key.id]);
    const all = await listKeys(w.deps, w.root);
    expect(all.ok && all.value).toHaveLength(2);

    const done = await revokeKey(w.deps, w.root, theirs.value.key.id);
    expect(done.ok && done.value.revokedAt).toBeGreaterThan(0);
    const again = await revokeKey(w.deps, w.root, theirs.value.key.id);
    expect(again.ok && again.value.revokedAt).toBe(done.ok ? done.value.revokedAt : -1);
  });
});

describe("settings", () => {
  it("saves an object per user and refuses anything else or too large", async () => {
    const w = await world();
    expect((await saveSettings(w.deps, w.ana, { tone: "calmado" })).ok).toBe(true);
    expect(await w.store.getSettings(w.ana.userId)).toEqual({ tone: "calmado" });
    expect(await w.store.getSettings(w.leo.userId)).toBeUndefined();
    for (const bad of [null, "x", [1], { big: "x".repeat(20_000) }])
      expect((await saveSettings(w.deps, w.ana, bad)).ok).toBe(false);
  });
});

describe("user management", () => {
  it("only the platform team lists accounts, each with its company name", async () => {
    const w = await world();
    const r = await listUsers(w.deps, w.root);
    expect(r.ok && r.value.map((x) => [x.user.email, x.companyName])).toEqual(
      expect.arrayContaining([
        ["ana@acme.co", "Acme"],
        ["leo@nubex.io", "Nubex"],
        ["root@musk.ai", undefined],
      ]),
    );
    expect(r.ok && r.value).toHaveLength(3);
    const denied = await listUsers(w.deps, w.ana);
    expect(!denied.ok && denied.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("creates platform accounts: logged, unique email, valid password, staff only", async () => {
    const w = await world();
    const made = await createStaff(w.deps, w.root, {
      email: "second@musk.ai",
      password: "password-9",
    });
    expect(made.ok && made.value).toMatchObject({ role: "super", email: "second@musk.ai" });
    expect((await login(w.deps, { email: "second@musk.ai", password: "password-9" })).ok).toBe(
      true,
    );
    expect((await w.store.listLog(3)).map((l) => l.text)).toContain(
      "Creaste la cuenta del equipo second@musk.ai",
    );
    const dup = await createStaff(w.deps, w.root, {
      email: "SECOND@musk.ai",
      password: "password-9",
    });
    expect(!dup.ok && dup.error.code).toBe("CONFLICT");
    const weak = await createStaff(w.deps, w.root, { email: "x@musk.ai", password: "short" });
    expect(!weak.ok && weak.error.code).toBe("VALIDATION_FAILED");
    const denied = await createStaff(w.deps, w.ana, {
      email: "evil@acme.co",
      password: "password-9",
    });
    expect(!denied.ok && denied.error.code).toBe("RESOURCE_NOT_FOUND");
    expect(await w.store.findUserByEmail("evil@acme.co")).toBeUndefined();
  });

  it("resets any account's password: the new one works, the old one stops", async () => {
    const w = await world();
    const r = await resetPassword(w.deps, w.root, w.ana.userId, "brand-new-pass");
    expect(r.ok).toBe(true);
    expect((await login(w.deps, { email: "ana@acme.co", password: "brand-new-pass" })).ok).toBe(
      true,
    );
    expect((await login(w.deps, { email: "ana@acme.co", password: "password-1" })).ok).toBe(false);
    expect((await w.store.listLog(2)).map((l) => l.text)).toContain(
      "Restableciste la contraseña de ana@acme.co",
    );
    const weak = await resetPassword(w.deps, w.root, w.ana.userId, "short");
    expect(!weak.ok && weak.error.code).toBe("VALIDATION_FAILED");
    const ghost = await resetPassword(
      w.deps,
      w.root,
      "00000000-0000-4000-8000-0000000000ff",
      "brand-new-pass",
    );
    expect(!ghost.ok && ghost.error.code).toBe("RESOURCE_NOT_FOUND");
    const denied = await resetPassword(w.deps, w.leo, w.ana.userId, "hijacked-pass");
    expect(!denied.ok && denied.error.code).toBe("RESOURCE_NOT_FOUND");
    expect((await login(w.deps, { email: "ana@acme.co", password: "hijacked-pass" })).ok).toBe(
      false,
    );
  });

  it("turns accounts off and on; a disabled account cannot sign in and answers like a wrong password", async () => {
    const w = await world();
    const off = await setUserDisabled(w.deps, w.root, w.ana.userId, true);
    expect(off.ok && off.value.disabledAt).toBeGreaterThan(0);
    const blocked = await login(w.deps, { email: "ana@acme.co", password: "password-1" });
    const wrong = await login(w.deps, { email: "ana@acme.co", password: "nope-nope-1" });
    expect(blocked).toEqual(wrong);
    const again = await setUserDisabled(w.deps, w.root, w.ana.userId, true);
    expect(again.ok && again.value.disabledAt).toBe(off.ok ? off.value.disabledAt : -1);
    const on = await setUserDisabled(w.deps, w.root, w.ana.userId, false);
    expect(on.ok && on.value.disabledAt).toBeUndefined();
    expect((await login(w.deps, { email: "ana@acme.co", password: "password-1" })).ok).toBe(true);
    expect((await w.store.listLog(4)).map((l) => l.text)).toEqual(
      expect.arrayContaining([
        "Desactivaste la cuenta de ana@acme.co",
        "Reactivaste la cuenta de ana@acme.co",
      ]),
    );
    const denied = await setUserDisabled(w.deps, w.ana, w.leo.userId, true);
    expect(!denied.ok && denied.error.code).toBe("RESOURCE_NOT_FOUND");
  });

  it("never locks the platform out: no self-disable and always one active platform account", async () => {
    const w = await world();
    const self = await setUserDisabled(w.deps, w.root, w.root.userId, true);
    expect(!self.ok && self.error.code).toBe("VALIDATION_FAILED");
    // A second platform account cannot turn off the only other one... until a third exists.
    const second = await createStaff(w.deps, w.root, {
      email: "second@musk.ai",
      password: "password-9",
    });
    if (!second.ok) throw new Error("setup failed");
    const secondActor = actorOf(second.value);
    expect((await setUserDisabled(w.deps, secondActor, w.root.userId, true)).ok).toBe(true);
    const last = await setUserDisabled(w.deps, secondActor, second.value.id, true);
    expect(!last.ok && last.error.code).toBe("VALIDATION_FAILED");
    const lastOther = await setUserDisabled(w.deps, w.root, second.value.id, true);
    expect(!lastOther.ok).toBe(true);
  });

  it("lets a person change their own password only with the current one", async () => {
    const w = await world();
    const wrong = await changeOwnPassword(w.deps, w.ana, {
      current: "not-it-1234",
      next: "another-pass-1",
    });
    expect(!wrong.ok && wrong.error).toMatchObject({
      code: "VALIDATION_FAILED",
      details: { fields: ["current_password"] },
    });
    const short = await changeOwnPassword(w.deps, w.ana, { current: "password-1", next: "short" });
    expect(!short.ok && short.error).toMatchObject({ details: { fields: ["new_password"] } });
    const huge = await changeOwnPassword(w.deps, w.ana, {
      current: "x".repeat(5_000),
      next: "another-pass-1",
    });
    expect(huge.ok).toBe(false);
    expect(
      (await changeOwnPassword(w.deps, w.ana, { current: "password-1", next: "another-pass-1" }))
        .ok,
    ).toBe(true);
    expect((await login(w.deps, { email: "ana@acme.co", password: "another-pass-1" })).ok).toBe(
      true,
    );
    expect((await login(w.deps, { email: "ana@acme.co", password: "password-1" })).ok).toBe(false);
    expect((await w.store.listLog(2)).map((l) => l.text)).toContain(
      "ana@acme.co cambió su contraseña",
    );
  });
});

describe("provider key (BYOK) in the database", () => {
  it("stores the key sealed, reads it back for its own company only, and shows only the last four", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    await approveCompany(w.deps, w.root, w.nubex);
    const r = await saveByok(w.deps, w.ana, {
      provider: "google",
      model: "gemini-3-flash",
      secret: " AIza-PRIVATE-9f2c ",
    });
    expect(r.ok && r.value.byok).toMatchObject({ provider: "google", last4: "9f2c" });

    const sealed = await w.store.getByokSecret(w.acme);
    expect(sealed).toBeDefined();
    expect(sealed).not.toContain("PRIVATE");
    expect(JSON.stringify(await w.store.getCompany(w.acme))).not.toContain("PRIVATE");
    expect(await readByokSecret(w.deps, w.acme)).toBe("AIza-PRIVATE-9f2c");
    expect(await readByokSecret(w.deps, w.nubex)).toBeUndefined();

    // A blob copied onto another company does not open there.
    await w.store.saveByokSecret(w.nubex, sealed ?? "");
    await expect(readByokSecret(w.deps, w.nubex)).rejects.toThrow();
  });

  it("replaces the key on a second save and deletes it when the company removes its provider", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    await saveByok(w.deps, w.ana, { provider: "google", model: "m", secret: "first-key-1111" });
    await saveByok(w.deps, w.ana, { provider: "anthropic", model: "m", secret: "second-key-2222" });
    expect(await readByokSecret(w.deps, w.acme)).toBe("second-key-2222");
    await removeByok(w.deps, w.ana);
    expect(await w.store.getByokSecret(w.acme)).toBeUndefined();
    expect(await readByokSecret(w.deps, w.acme)).toBeUndefined();
  });

  it("refuses to save a key when secret storage is not configured, and stores nothing", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    const { store, hasher, minter, clock, ids } = w.deps;
    const noBox = { store, hasher, minter, clock, ids };
    const r = await saveByok(noBox, w.ana, {
      provider: "google",
      model: "m",
      secret: "never-stored-1234",
    });
    expect(!r.ok && r.error.code).toBe("INTERNAL_ERROR");
    expect(await w.store.getByokSecret(w.acme)).toBeUndefined();
    expect((await w.store.getCompany(w.acme))?.byok).toBeNull();
    expect(await readByokSecret(noBox, w.acme)).toBeUndefined();
  });
});

describe("providers and models", () => {
  it("lists the built-in providers when no catalog is configured, and filters by provider", async () => {
    const w = await world();
    const all = await listProviders(w.deps);
    expect(all.ok && all.value.map((p) => p.provider)).toEqual(["anthropic", "google", "openai"]);
    const one = await listProviders(w.deps, "google");
    expect(one.ok && one.value).toEqual([
      {
        provider: "google",
        label: "Google",
        supported: true,
        models: GOOGLE_MODELS,
      },
    ]);
    const bad = await listProviders(w.deps, "nope");
    expect(!bad.ok && [bad.error.code, bad.error.details]).toEqual([
      "VALIDATION_FAILED",
      { fields: ["provider"] },
    ]);
  });

  it("reads the list from the configured catalog (the database), and saving a key follows it", async () => {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    const onlyGoogle = {
      ...w.deps,
      providers: {
        list: () =>
          Promise.resolve([
            { provider: "google" as const, label: "Google", supported: true, models: ["g-1"] },
          ]),
      },
    };
    const listed = await listProviders(onlyGoogle);
    expect(listed.ok && listed.value.map((p) => p.models)).toEqual([["g-1"]]);
    const refused = await saveByok(onlyGoogle, w.ana, {
      provider: "openai",
      model: "gpt-5",
      secret: "sk-private-1234",
    });
    expect(!refused.ok && refused.error.details).toEqual({ fields: ["provider"] });
    expect(await w.store.getByokSecret(w.acme)).toBeUndefined();
  });
});

describe("testing the provider connection", () => {
  const probes: { provider: string; model: string; apiKey: string }[] = [];
  let answer: ProbeResult = { ok: true, durationMs: 42 };
  const probe: ProviderProbe = {
    probe: (input) => {
      probes.push(input);
      return Promise.resolve(answer);
    },
    listModels: () => Promise.resolve({ ok: true, models: [] }),
  };
  async function ready() {
    probes.length = 0;
    answer = { ok: true, durationMs: 42 };
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    return { ...w, probed: { ...w.deps, probe } };
  }

  it("tests the stored connection with the opened key and reports without echoing it", async () => {
    const w = await ready();
    await saveByok(w.deps, w.ana, {
      provider: "google",
      model: "gemini-2.5-flash",
      secret: "AIza-PRIVATE-9f2c",
    });
    const r = await testByok(w.probed, w.ana);
    expect(r).toEqual({
      ok: true,
      value: { ok: true, provider: "google", model: "gemini-2.5-flash", durationMs: 42 },
    });
    expect(probes).toEqual([
      { provider: "google", model: "gemini-2.5-flash", apiKey: "AIza-PRIVATE-9f2c" },
    ]);
    expect(JSON.stringify(r)).not.toContain("PRIVATE");
  });

  it("tests a key before it is saved, and saves nothing", async () => {
    const w = await ready();
    const r = await testByok(w.probed, w.ana, {
      provider: "google",
      model: "gemini-2.5-pro",
      secret: "  AIza-candidate-1234  ",
    });
    expect(r.ok && r.value).toMatchObject({ ok: true, model: "gemini-2.5-pro" });
    expect(probes).toEqual([
      { provider: "google", model: "gemini-2.5-pro", apiKey: "AIza-candidate-1234" },
    ]);
    expect(await w.store.getByokSecret(w.acme)).toBeUndefined();
    expect((await w.store.getCompany(w.acme))?.byok).toBeNull();
  });

  it("reports what the provider said as data when the test fails", async () => {
    const w = await ready();
    answer = {
      ok: false,
      durationMs: 7,
      code: "LLM_KEY_INVALID",
      message: "The model provider rejected the API key",
      details: { provider: "google", provider_status: 400, provider_message: "API key not valid" },
    };
    const r = await testByok(w.probed, w.ana, {
      provider: "google",
      model: "gemini-2.5-flash",
      secret: "AIza-wrong-key-1",
    });
    expect(r).toEqual({
      ok: true,
      value: {
        ok: false,
        provider: "google",
        model: "gemini-2.5-flash",
        durationMs: 7,
        error: {
          code: "LLM_KEY_INVALID",
          message: "The model provider rejected the API key",
          details: {
            provider: "google",
            provider_status: 400,
            provider_message: "API key not valid",
          },
        },
      },
    });
  });

  it("does not call a provider that cannot answer yet", async () => {
    const w = await ready();
    const r = await testByok(w.probed, w.ana, {
      provider: "openai",
      model: "gpt-5",
      secret: "sk-private-1234",
    });
    expect(r.ok && r.value).toMatchObject({ ok: false, error: { code: "LLM_NOT_CONFIGURED" } });
    expect(probes).toHaveLength(0);
  });

  it("answers 422 when nothing is connected or the candidate is not valid, and needs an approved company and a probe", async () => {
    const w = await ready();
    const none = await testByok(w.probed, w.ana);
    expect(!none.ok && [none.error.code, none.error.details]).toEqual([
      "VALIDATION_FAILED",
      { fields: ["provider"] },
    ]);
    for (const [input, field] of [
      [{ provider: "nope", model: "m", secret: "AIza-candidate-1234" }, "provider"],
      [{ provider: "google", model: "", secret: "AIza-candidate-1234" }, "model"],
      [{ provider: "google", model: "m", secret: "x" }, "secret"],
    ] as const) {
      const r = await testByok(w.probed, w.ana, input);
      expect(!r.ok && r.error.details).toEqual({ fields: [field] });
    }
    const pending = await testByok(w.probed, w.leo, {
      provider: "google",
      model: "m",
      secret: "AIza-candidate-1234",
    });
    expect(!pending.ok && pending.error.details).toEqual({ fields: ["company"] });
    const noProbe = await testByok(w.deps, w.ana, {
      provider: "google",
      model: "m",
      secret: "AIza-candidate-1234",
    });
    expect(!noProbe.ok && noProbe.error.code).toBe("INTERNAL_ERROR");
    expect(probes).toHaveLength(0);
  });
});

describe("checking which models a key can use", () => {
  const calls: { model: string; apiKey: string }[] = [];
  /** The provider lists a model for everyone but refuses some of them for this key. */
  const refused = new Set(["gemini-2.5-flash"]);
  /** What the provider says the key can see: some catalog models and others we do not list. */
  let listed: ListModelsResult = {
    ok: true,
    models: ["gemini-3.5-flash", "gemini-3.4-flash", "gemini-2.5-flash", "gemini-3.4-flash"],
  };
  const probe: ProviderProbe = {
    listModels: () => Promise.resolve(listed),
    probe: (input) => {
      calls.push({ model: input.model, apiKey: input.apiKey });
      return Promise.resolve(
        refused.has(input.model)
          ? {
              ok: false,
              durationMs: 5,
              code: "LLM_NOT_CONFIGURED",
              message: "The provider does not offer the model to this key",
              details: { provider: "google", provider_status: 404 },
            }
          : { ok: true, durationMs: 9 },
      );
    },
  };
  async function ready() {
    calls.length = 0;
    listed = {
      ok: true,
      models: ["gemini-3.5-flash", "gemini-3.4-flash", "gemini-2.5-flash", "gemini-3.4-flash"],
    };
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    return { ...w, probed: { ...w.deps, probe } };
  }

  it("also returns the models the provider says the key sees that are not in the catalog, untried", async () => {
    const w = await ready();
    const r = await checkByokModels(w.probed, w.ana, {
      provider: "google",
      secret: "AIza-candidate-1234",
    });
    const models = r.ok ? r.value.models : [];
    const extra = models.filter((m) => m.source === "provider");
    // Listed by the provider, not in the catalog, shown once, and not tried (so not "available").
    expect(extra).toEqual([{ id: "gemini-3.4-flash", available: null, source: "provider" }]);
    expect(models.filter((m) => m.source === "catalog").every((m) => m.available !== null)).toBe(
      true,
    );
    expect(calls.map((c) => c.model)).not.toContain("gemini-3.4-flash");
    // The catalog comes first, in its order, then what only the provider listed.
    expect(models.at(-1)?.id).toBe("gemini-3.4-flash");
  });

  it("still checks the catalog when the provider's own list cannot be had", async () => {
    const w = await ready();
    listed = { ok: false, code: "LLM_PROVIDER_UNAVAILABLE", message: "down" };
    const r = await checkByokModels(w.probed, w.ana, {
      provider: "google",
      secret: "AIza-candidate-1234",
    });
    expect(r.ok && r.value.models.every((m) => m.source === "catalog")).toBe(true);
    expect(r.ok && r.value.models.length).toBeGreaterThan(0);
  });

  it("tries each model of the provider with the key and says which ones answer, in catalog order", async () => {
    const w = await ready();
    const r = await checkByokModels(w.probed, w.ana, {
      provider: "google",
      secret: "  AIza-candidate-1234  ",
    });
    expect(r.ok && r.value.provider).toBe("google");
    expect(
      r.ok && r.value.models.filter((m) => m.source === "catalog").map((m) => [m.id, m.available]),
    ).toEqual([...GOOGLE_MODELS.map((id) => [id, id !== "gemini-2.5-flash"])]);
    expect(r.ok && r.value.models.find((m) => m.id === "gemini-2.5-flash")?.error).toMatchObject({
      code: "LLM_NOT_CONFIGURED",
      details: { provider_status: 404 },
    });
    expect(calls.every((c) => c.apiKey === "AIza-candidate-1234")).toBe(true);
    expect(JSON.stringify(r)).not.toContain("candidate-1234");
    expect(await w.store.getByokSecret(w.acme)).toBeUndefined(); // nothing saved
  });

  it("uses the stored key when none is sent, only for the provider it was saved for", async () => {
    const w = await ready();
    await saveByok(w.deps, w.ana, {
      provider: "google",
      model: "gemini-3.8-flash",
      secret: "AIza-stored-1234",
    });
    const r = await checkByokModels(w.probed, w.ana, { provider: "google" });
    expect(r.ok && r.value.models.some((m) => m.available)).toBe(true);
    expect(calls[0]?.apiKey).toBe("AIza-stored-1234");
    const other = await checkByokModels(w.probed, w.ana, { provider: "openai" });
    expect(!other.ok && other.error.details).toEqual({ fields: ["provider"] });
  });

  it("does not call a provider that cannot answer yet, and validates the input", async () => {
    const w = await ready();
    const closed = await checkByokModels(w.probed, w.ana, {
      provider: "openai",
      secret: "sk-private-1234",
    });
    expect(closed.ok && closed.value.models.every((m) => !m.available)).toBe(true);
    expect(calls).toHaveLength(0);
    for (const [input, field] of [
      [{ provider: "nope", secret: "AIza-candidate-1234" }, "provider"],
      [{ provider: "google", secret: "x" }, "secret"],
      [{ provider: "google" }, "provider"], // nothing stored to use
    ] as const) {
      const r = await checkByokModels(w.probed, w.ana, input);
      expect(!r.ok && r.error.details).toEqual({ fields: [field] });
    }
    const noProbe = await checkByokModels(w.deps, w.ana, {
      provider: "google",
      secret: "AIza-candidate-1234",
    });
    expect(!noProbe.ok && noProbe.error.code).toBe("INTERNAL_ERROR");
  });
});

describe("skills", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: { address: { type: "string" }, notes: { type: ["string", "null"] } },
    required: ["address", "notes"],
  };
  const good = {
    slug: "crear_servicio",
    description:
      "Crea un servicio en SOS. Úsala cuando la persona pida una grúa y ya dé su dirección. No la uses para consultar.",
    url: "https://sos.example.com/hooks/crear",
    inputSchema: schema,
  };

  async function approved() {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    await approveCompany(w.deps, w.root, w.nubex);
    return w;
  }

  it("registers a skill: secret shown once and stored sealed, version 1, enabled, default timeout", async () => {
    const w = await approved();
    const r = await createSkill(w.deps, w.ana, good);
    expect(r.ok && r.value.secret).toMatch(/^whsec_fake/);
    expect(r.ok && r.value.skill).toMatchObject({
      slug: "crear_servicio",
      version: 1,
      enabled: true,
      timeoutMs: 5_000,
      idempotent: false,
      companyId: w.acme,
    });
    expect(r.ok && r.value.advice).toEqual([]);
    const stored = await w.deps.skills?.registry.findBySlug(w.acme, "crear_servicio");
    expect(stored?.sealedSecret).not.toContain("whsec_fake");
    expect(fakeSecretBox.open(stored?.sealedSecret ?? "", stored?.id ?? "")).toBe(
      r.ok ? r.value.secret : "?",
    );
    expect((await w.store.listLog(2)).map((l) => l.text)).toContain(
      "Acme registró la skill crear_servicio",
    );
  });

  it("advises on a thin description without refusing it", async () => {
    const w = await approved();
    const r = await createSkill(w.deps, w.ana, { ...good, description: "Crea un servicio." });
    expect(r.ok && r.value.advice).toHaveLength(1);
  });

  it("refuses bad input and names the field", async () => {
    const w = await approved();
    const cases: [Partial<typeof good> & { timeoutMs?: number }, string][] = [
      [{ slug: "Crear Servicio" }, "slug"],
      [{ slug: "a__b" }, "slug"],
      [{ description: "corta" }, "description"],
      [{ url: "http://sos.example.com/x" }, "url"],
      [{ url: "https://localhost/x" }, "url"],
      [{ url: "https://intranet.internal/x" }, "url"],
      [{ url: "https://user:pass@sos.example.com/x" }, "url"],
      [{ url: "https://" }, "url"],
      [{ url: "not a url" }, "url"],
      [{ timeoutMs: 100 }, "timeout_ms"],
      [{ timeoutMs: 60_000 }, "timeout_ms"],
    ];
    for (const [patch, field] of cases) {
      const r = await createSkill(w.deps, w.ana, { ...good, ...patch });
      expect([JSON.stringify(patch), !r.ok && r.error.code, !r.ok && r.error.details]).toEqual([
        JSON.stringify(patch),
        "VALIDATION_FAILED",
        { fields: [field] },
      ]);
    }
    expect(await w.deps.skills?.registry.list(w.acme)).toEqual([]);
  });

  it("accepts a plain-http local address only when the server runs in local development mode", async () => {
    const w = await approved();
    const local = { ...good, url: "http://localhost:4000/hook" };
    expect((await createSkill(w.deps, w.ana, local)).ok).toBe(false);
    if (w.deps.skills === undefined) throw new Error("setup");
    const dev = { ...w.deps, skills: { ...w.deps.skills, allowLocalUrls: true } };
    const made = await createSkill(dev, w.ana, local);
    expect(made.ok && made.value.skill.url).toBe("http://localhost:4000/hook");
    // A user or password in the address is never accepted.
    const creds = await createSkill(dev, w.ana, {
      ...good,
      slug: "otra",
      url: "http://user:pass@localhost:4000/hook",
    });
    expect(!creds.ok && creds.error.details).toEqual({ fields: ["url"] });
    // Switching to a local address by an update follows the same rule.
    const first = await createSkill(w.deps, w.leo, good);
    if (!first.ok) throw new Error("setup");
    expect((await updateSkill(w.deps, w.leo, first.value.skill.id, { url: local.url })).ok).toBe(
      false,
    );
    expect((await updateSkill(dev, w.leo, first.value.skill.id, { url: local.url })).ok).toBe(true);
  });

  it("refuses a schema outside the strict subset and lists why", async () => {
    const w = await approved();
    const r = await createSkill(w.deps, w.ana, {
      ...good,
      inputSchema: { ...schema, required: ["address"] },
    });
    expect(!r.ok && r.error).toMatchObject({
      code: "VALIDATION_FAILED",
      details: { fields: ["input_schema"] },
    });
    expect(!r.ok && JSON.stringify(r.error.details)).toContain("missing: notes");
  });

  it("refuses a repeated name with CONFLICT, and only a company that is active, and not staff", async () => {
    const w = await approved();
    await createSkill(w.deps, w.ana, good);
    const dup = await createSkill(w.deps, w.ana, good);
    expect(!dup.ok && dup.error.code).toBe("CONFLICT");
    expect((await createSkill(w.deps, w.leo, good)).ok).toBe(true); // another company, same name
    const staff = await createSkill(w.deps, w.root, good);
    expect(!staff.ok && staff.error.code).toBe("RESOURCE_NOT_FOUND");

    const fresh = await world();
    const pending = await createSkill(fresh.deps, fresh.ana, good);
    expect(!pending.ok && pending.error.code).toBe("VALIDATION_FAILED");
  });

  it("limits a company to 50 skills", async () => {
    const w = await approved();
    for (let i = 0; i < 50; i += 1)
      expect((await createSkill(w.deps, w.ana, { ...good, slug: `skill_${String(i)}` })).ok).toBe(
        true,
      );
    const over = await createSkill(w.deps, w.ana, { ...good, slug: "one_more" });
    expect(!over.ok && over.error.code).toBe("VALIDATION_FAILED");
  });

  it("lists only the company's own skills", async () => {
    const w = await approved();
    await createSkill(w.deps, w.ana, good);
    await createSkill(w.deps, w.leo, { ...good, slug: "otra" });
    const mine = await listSkills(w.deps, w.ana);
    expect(mine.ok && mine.value.map((s) => s.slug)).toEqual(["crear_servicio"]);
  });

  it("bumps the version when what the assistant sees or calls changes, not when it is switched off", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    const id = made.value.skill.id;
    const off = await updateSkill(w.deps, w.ana, id, { enabled: false });
    expect(off.ok && [off.value.skill.enabled, off.value.skill.version]).toEqual([false, 1]);
    const same = await updateSkill(w.deps, w.ana, id, { description: good.description });
    expect(same.ok && same.value.skill.version).toBe(1);
    const edited = await updateSkill(w.deps, w.ana, id, {
      url: "https://sos.example.com/v2",
      timeoutMs: 9_000,
      idempotent: true,
    });
    expect(edited.ok && edited.value.skill).toMatchObject({
      version: 2,
      url: "https://sos.example.com/v2",
      timeoutMs: 9_000,
      idempotent: true,
      enabled: false,
    });
    const bad = await updateSkill(w.deps, w.ana, id, { url: "http://insecure.example.com" });
    expect(!bad.ok && bad.error.code).toBe("VALIDATION_FAILED");
    expect((await w.deps.skills?.registry.get(w.acme, id))?.version).toBe(2);
  });

  it("never lets one company change, rotate, delete or test another's skill", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    const id = made.value.skill.id;
    for (const r of [
      await updateSkill(w.deps, w.leo, id, { enabled: false }),
      await rotateSkillSecret(w.deps, w.leo, id),
      await deleteSkill(w.deps, w.leo, id),
      await testSkill(w.deps, w.leo, id, { address: "x", notes: null }),
    ]) {
      expect(!r.ok && r.error.code).toBe("RESOURCE_NOT_FOUND");
    }
    expect(await w.deps.skills?.registry.get(w.acme, id)).toBeDefined();
  });

  it("rotates the signing secret: a new one is shown once and the old one stops opening", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    const rotated = await rotateSkillSecret(w.deps, w.ana, made.value.skill.id);
    expect(rotated.ok && rotated.value.secret).not.toBe(made.value.secret);
    const stored = await w.deps.skills?.registry.get(w.acme, made.value.skill.id);
    expect(fakeSecretBox.open(stored?.sealedSecret ?? "", made.value.skill.id)).toBe(
      rotated.ok ? rotated.value.secret : "?",
    );
  });

  it("deletes a skill, even from a company that was suspended", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    await suspendCompany(w.deps, w.root, w.acme, "x");
    expect((await deleteSkill(w.deps, w.ana, made.value.skill.id)).ok).toBe(true);
    expect(await w.deps.skills?.registry.list(w.acme)).toEqual([]);
    expect((await createSkill(w.deps, w.ana, good)).ok).toBe(false);
  });

  it("tests a skill: checks the arguments, signs with the real secret in test mode, reports the answer", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    const id = made.value.skill.id;

    const wrong = await testSkill(w.deps, w.ana, id, { address: 5 });
    expect(!wrong.ok && wrong.error.code).toBe("VALIDATION_FAILED");
    expect(!wrong.ok && JSON.stringify(wrong.error.details)).toContain(
      "$.address: must be a string",
    );
    expect(invocations).toHaveLength(0);
    const notObject = await testSkill(w.deps, w.ana, id, "x");
    expect(!notObject.ok && notObject.error.code).toBe("VALIDATION_FAILED");

    const r = await testSkill(w.deps, w.ana, id, { address: "Calle 1", notes: null });
    expect(r.ok && r.value).toEqual({ ok: true, status: 201, durationMs: 12, message: '{"id":7}' });
    expect(invocations[0]).toMatchObject({
      url: good.url,
      slug: "crear_servicio",
      version: 1,
      mode: "test",
      idempotent: false,
      secret: made.value.secret,
      arguments: { address: "Calle 1", notes: null },
    });
    expect(invocations[0]?.callId).toMatch(/^test_/);
  });

  it("reports why a test failed, in words the company can act on", async () => {
    const w = await approved();
    const made = await createSkill(w.deps, w.ana, good);
    if (!made.ok) throw new Error("setup failed");
    nextInvocation = () => ({
      outcome: {
        ok: false,
        error: { code: "skill.error.http", message: "Your endpoint answered 500" },
      },
      status: 500,
      durationMs: 30,
    });
    const r = await testSkill(w.deps, w.ana, made.value.skill.id, { address: "x", notes: null });
    expect(r.ok && r.value).toEqual({
      ok: false,
      status: 500,
      durationMs: 30,
      message: "Your endpoint answered 500",
    });
  });
});

describe("http skills", () => {
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      id: { type: "string" },
      address: { type: "string" },
      notes: { type: ["string", "null"] },
    },
    required: ["id", "address", "notes"],
  };
  const http = {
    slug: "update_service",
    description:
      "Updates a service. Use it when the person changes the address of a request they already made. Do not use it to create one.",
    url: "https://api.example.com/v1/services/{id}",
    kind: "http" as const,
    method: "PUT" as const,
    inputSchema: schema,
  };

  async function approved() {
    const w = await world();
    await approveCompany(w.deps, w.root, w.acme);
    return w;
  }

  it("registers an http skill with its method, and a webhook one keeps POST and write as before", async () => {
    const w = await approved();
    const r = await createSkill(w.deps, w.ana, http);
    expect(r.ok && r.value.skill).toMatchObject({ kind: "http", method: "PUT", access: "write" });
    const hook = await createSkill(w.deps, w.ana, {
      slug: "legacy_hook",
      description:
        "Creates a service through the signed webhook. Use it when the person asks for a tow. Do not use it to look things up.",
      url: "https://sos.example.com/hooks/crear",
      inputSchema: schema,
    });
    expect(hook.ok && hook.value.skill).toMatchObject({
      kind: "webhook",
      method: "POST",
      access: "write",
    });
  });

  it("defaults access to read for GET and write for the other methods, and lets the company say otherwise", async () => {
    const w = await approved();
    const get = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "find_property",
      url: "https://api.example.com/v1/properties",
      method: "GET",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: { code: { type: "string" } },
        required: ["code"],
      },
    });
    expect(get.ok && get.value.skill.access).toBe("read");
    const search = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "search_things",
      method: "POST",
      url: "https://api.example.com/v1/search",
      access: "read",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
    expect(search.ok && search.value.skill).toMatchObject({ method: "POST", access: "read" });
  });

  it("refuses what can never work, and names the field", async () => {
    const w = await approved();
    const cases: [Record<string, unknown>, string][] = [
      [{ kind: "webhook", method: "GET" }, "method"],
      [{ kind: "webhook", method: "POST", url: "https://sos.example.com/{id}" }, "url"],
      [{ kind: "other" }, "kind"],
      [{ method: "TRACE" }, "method"],
      [{ access: "both" }, "access"],
      // {name} must be an argument the model always gives.
      [{ url: "https://api.example.com/v1/{missing}" }, "url"],
      [{ url: "https://api.example.com/v1/{notes}" }, "url"],
      // GET and DELETE send the rest as a query: only plain values fit.
      [
        {
          method: "GET",
          inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: { id: { type: "string" }, filter: { type: "object" } },
            required: ["id", "filter"],
          },
        },
        "input_schema",
      ],
    ];
    for (const [patch, field] of cases) {
      const r = await createSkill(w.deps, w.ana, { ...http, ...patch });
      expect([JSON.stringify(patch), !r.ok && r.error.code, !r.ok && r.error.details]).toEqual([
        JSON.stringify(patch),
        "VALIDATION_FAILED",
        expect.objectContaining({ fields: [field] }),
      ]);
    }
    expect(await w.deps.skills?.registry.list(w.acme)).toEqual([]);
  });

  it("makes a new version when the method or access change, and not when only enabled does", async () => {
    const w = await approved();
    const created = await createSkill(w.deps, w.ana, http);
    if (!created.ok) throw new Error("setup");
    const id = created.value.skill.id;
    const off = await updateSkill(w.deps, w.ana, id, { enabled: false });
    expect(off.ok && off.value.skill.version).toBe(1);
    const patched = await updateSkill(w.deps, w.ana, id, { method: "PATCH" });
    expect(patched.ok && patched.value.skill).toMatchObject({ method: "PATCH", version: 2 });
    const read = await updateSkill(w.deps, w.ana, id, { access: "read" });
    expect(read.ok && read.value.skill).toMatchObject({ access: "read", version: 3 });
    const bad = await updateSkill(w.deps, w.ana, id, { url: "https://api.example.com/{nope}" });
    expect(!bad.ok && bad.error.code).toBe("VALIDATION_FAILED");
  });

  it("tests an http skill through the invoker with its kind and method", async () => {
    const w = await approved();
    const created = await createSkill(w.deps, w.ana, http);
    if (!created.ok) throw new Error("setup");
    await testSkill(w.deps, w.ana, created.value.skill.id, { id: "9", address: "x", notes: null });
    expect(invocations[0]).toMatchObject({
      kind: "http",
      method: "PUT",
      url: "https://api.example.com/v1/services/{id}",
      mode: "test",
    });
  });

  it("lets an http skill act with the person's credential, and refuses it anywhere else", async () => {
    const w = await approved();
    const ok = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "find_service",
      method: "GET",
      url: "https://api.example.com/v1/services",
      auth: "user_token",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
    expect(ok.ok && ok.value.skill.auth).toBe("user_token");
    const plain = await createSkill(w.deps, w.ana, { ...http, slug: "plain_one" });
    expect(plain.ok && plain.value.skill.auth).toBe("none");
    for (const [patch, field] of [
      [
        { kind: "webhook", method: "POST", url: "https://sos.example.com/h", auth: "user_token" },
        "auth",
      ],
      [{ auth: "bearer" }, "auth"],
    ] as const) {
      const r = await createSkill(w.deps, w.ana, { ...http, slug: "bad_one", ...patch });
      expect([JSON.stringify(patch), !r.ok && r.error.details]).toEqual([
        JSON.stringify(patch),
        expect.objectContaining({ fields: [field] }),
      ]);
    }
  });

  it("asks for confirmation by default on a write, and not on a read", async () => {
    const w = await approved();
    const write = await createSkill(w.deps, w.ana, http);
    expect(write.ok && write.value.skill.confirm).toBe(true);
    const read = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "find_service",
      method: "GET",
      url: "https://api.example.com/v1/services",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
    expect(read.ok && read.value.skill.confirm).toBe(false);
  });

  it("lets a signed write skip the confirmation, but never a write with the person's credential", async () => {
    const w = await approved();
    const signed = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "signed_one",
      confirm: false,
    });
    expect(signed.ok && signed.value.skill.confirm).toBe(false);
    const asPerson = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "as_person",
      auth: "user_token",
      confirm: false,
    });
    expect(!asPerson.ok && asPerson.error.details).toMatchObject({ fields: ["confirm"] });
    const reader = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "reads_as_person",
      method: "GET",
      url: "https://api.example.com/v1/services",
      auth: "user_token",
      confirm: false,
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
    expect(reader.ok && reader.value.skill.confirm).toBe(false);
  });

  it("keeps the confirmation on when an update turns a skill into a write with the person's credential", async () => {
    const w = await approved();
    const reader = await createSkill(w.deps, w.ana, {
      ...http,
      slug: "reads_as_person",
      method: "GET",
      url: "https://api.example.com/v1/services",
      auth: "user_token",
      inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
    });
    if (!reader.ok) throw new Error("setup");
    const id = reader.value.skill.id;
    expect(reader.value.skill.confirm).toBe(false);
    const turned = await updateSkill(w.deps, w.ana, id, { method: "POST", access: "write" });
    expect(turned.ok && turned.value.skill).toMatchObject({
      access: "write",
      confirm: true,
      version: 2,
    });
    const off = await updateSkill(w.deps, w.ana, id, { confirm: false });
    expect(!off.ok && off.error.details).toMatchObject({ fields: ["confirm"] });
  });

  it("makes a new version when the confirmation is switched", async () => {
    const w = await approved();
    const created = await createSkill(w.deps, w.ana, { ...http, slug: "signed_one" });
    if (!created.ok) throw new Error("setup");
    const off = await updateSkill(w.deps, w.ana, created.value.skill.id, { confirm: false });
    expect(off.ok && off.value.skill).toMatchObject({ confirm: false, version: 2 });
  });

  it("makes a new version when the credential setting changes, and keeps a webhook from taking it", async () => {
    const w = await approved();
    const created = await createSkill(w.deps, w.ana, http);
    if (!created.ok) throw new Error("setup");
    const changed = await updateSkill(w.deps, w.ana, created.value.skill.id, {
      auth: "user_token",
    });
    expect(changed.ok && changed.value.skill).toMatchObject({ auth: "user_token", version: 2 });
    const hook = await createSkill(w.deps, w.ana, {
      slug: "legacy_hook",
      description:
        "Creates a service through the signed webhook. Use it when the person asks for a tow. Do not use it to look things up.",
      url: "https://sos.example.com/hooks/crear",
      inputSchema: schema,
    });
    if (!hook.ok) throw new Error("setup");
    const bad = await updateSkill(w.deps, w.ana, hook.value.skill.id, { auth: "user_token" });
    expect(!bad.ok && bad.error.details).toMatchObject({ fields: ["auth"] });
  });
});
