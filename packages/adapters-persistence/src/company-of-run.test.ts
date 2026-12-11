import { asBotVersionId, asConversationId, asRunId, asTenantId, type Run } from "@chatbot/domain";
import type { CompanyRecord } from "@chatbot/ports";
import { InMemoryConsoleStore, InMemoryPersistence } from "@chatbot/ports/testing";
import { describe, expect, it } from "vitest";

import { createCompanyOfRun } from "./company-of-run";

const COMPANY = "00000000-0000-4000-8000-0000000000c1";
const USER = "00000000-0000-4000-8000-0000000000a1";
const STAFF = "00000000-0000-4000-8000-0000000000a2";
const MVP = asTenantId("00000000-0000-4000-8000-000000000001");
const CONV = asConversationId("00000000-0000-4000-8000-0000000000d1");

const company: CompanyRecord = {
  id: COMPANY,
  name: "Acme",
  domain: "acme.co",
  adminEmail: "ana@acme.co",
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
};

const runIn = (tenant: string): Run => ({
  id: asRunId("00000000-0000-4000-8000-0000000000e1"),
  tenantId: asTenantId(tenant),
  conversationId: CONV,
  botVersionId: asBotVersionId("00000000-0000-4000-8000-000000000002"),
  status: "queued",
  triggerItemId: "t" as never,
  cancelRequested: false,
  createdAt: 1 as never,
});

async function world(tenant: string, owner?: string) {
  const store = new InMemoryConsoleStore();
  await store.createCompanyAccount(company, {
    id: USER,
    email: "ana@acme.co",
    passwordHash: "h",
    role: "company",
    companyId: COMPANY,
    createdAt: 1,
  });
  await store.createUser({
    id: STAFF,
    email: "root@musk.ai",
    passwordHash: "h",
    role: "super",
    createdAt: 1,
  });
  const persistence = new InMemoryPersistence();
  await persistence.withTenant(asTenantId(tenant), (r) =>
    r.conversations.create({
      id: CONV,
      tenantId: asTenantId(tenant),
      botVersionId: asBotVersionId("00000000-0000-4000-8000-000000000002"),
      status: "bot",
      createdAt: 1 as never,
      ...(owner === undefined ? {} : { userId: owner }),
    }),
  );
  return createCompanyOfRun({ persistence, store });
}

describe("createCompanyOfRun", () => {
  it("a thread opened by a console user belongs to that user's company", async () => {
    expect(await (await world(MVP, USER))(runIn(MVP))).toEqual({
      companyId: COMPANY,
      viaConsole: true,
    });
  });

  it("a thread in a company's own tenant (opened with its API key) belongs to that company", async () => {
    expect(await (await world(COMPANY))(runIn(COMPANY))).toEqual({
      companyId: COMPANY,
      viaConsole: false,
    });
  });

  it("a thread that belongs to nobody, or to platform staff, has no company", async () => {
    expect(await (await world(MVP))(runIn(MVP))).toBeUndefined();
    expect(await (await world(MVP, STAFF))(runIn(MVP))).toBeUndefined();
  });
});
