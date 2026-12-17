import type { CompanyOfRun, ConsoleStore, Persistence } from "@chatbot/ports";

/**
 * Finds the company a run belongs to, from the data alone (see `CompanyOfRun`). Built from the
 * ports, so it works over any storage; it lives here because it joins conversations and accounts.
 */
export function createCompanyOfRun(deps: {
  readonly persistence: Persistence;
  readonly store: ConsoleStore;
}): CompanyOfRun {
  return async (run) => {
    const conversation = await deps.persistence.withTenant(run.tenantId, (r) =>
      r.conversations.get(run.conversationId),
    );
    const app = conversation?.appId === undefined ? {} : { appId: conversation.appId };
    if (conversation?.userId !== undefined) {
      const companyId = (await deps.store.findUserById(conversation.userId))?.companyId;
      return companyId === undefined ? undefined : { companyId, viaConsole: true, ...app };
    }
    return (await deps.store.getCompany(run.tenantId)) === undefined
      ? undefined
      : { companyId: run.tenantId, viaConsole: false, ...app };
  };
}
