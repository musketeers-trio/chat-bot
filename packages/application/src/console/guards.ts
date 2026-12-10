import { domainError, err, ok, type DomainError, type Result } from "@chatbot/domain";
import type { CompanyRecord, ConsoleStore } from "@chatbot/ports";

import type { Actor } from "./types";

export const notFound = (what: string): DomainError =>
  domainError("RESOURCE_NOT_FOUND", `${what} not found`, "tenant");

export const invalid = (message: string, field: string): DomainError =>
  domainError("VALIDATION_FAILED", message, "tenant", { fields: [field] });

/**
 * A resource outside the caller's scope is a 404, never a 403 (API standard): a company user
 * cannot learn that another company exists, and a company user cannot tell a platform-only
 * route from a missing one.
 */
export function requireSuper(actor: Actor): Result<true, DomainError> {
  return actor.role === "super" ? ok(true) : err(notFound("Resource"));
}

/** The company the actor administers. Platform staff have none. */
export async function ownCompany(
  store: ConsoleStore,
  actor: Actor,
): Promise<Result<CompanyRecord, DomainError>> {
  if (actor.role !== "company" || actor.companyId === undefined) return err(notFound("Company"));
  const company = await store.getCompany(actor.companyId);
  return company === undefined ? err(notFound("Company")) : ok(company);
}

/** Platform staff can reach any company; a company user only their own. */
export async function reachableCompany(
  store: ConsoleStore,
  actor: Actor,
  companyId: string,
): Promise<Result<CompanyRecord, DomainError>> {
  if (actor.role === "company" && actor.companyId !== companyId) return err(notFound("Company"));
  const company = await store.getCompany(companyId);
  return company === undefined ? err(notFound("Company")) : ok(company);
}
