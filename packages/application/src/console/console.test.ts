import { InMemoryConsoleStore, fakePasswordHasher } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import {
  acknowledgeNotice,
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
  saveByok,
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

function setup() {
  let n = 0;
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
