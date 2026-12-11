import type { JsonObject } from "./json";

/** Who has to fix it. Chooses the API error code and who is told (tenant or platform). */
export type Fault = "tenant" | "platform";

/** Stable public codes. They are contract: add, never rename. */
export type ErrorCode =
  | "RUN_LIMIT_EXCEEDED"
  | "INVALID_STATE_TRANSITION"
  | "RESOURCE_NOT_FOUND"
  | "VALIDATION_FAILED"
  | "APPROVAL_INVALID"
  | "APPROVAL_ALREADY_DECIDED"
  | "CONFLICT"
  | "RATE_LIMIT_EXCEEDED"
  | "UNAUTHENTICATED"
  | "LLM_KEY_INVALID"
  | "LLM_NOT_CONFIGURED"
  | "LLM_QUOTA_EXCEEDED"
  | "LLM_PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";

export interface DomainError {
  readonly code: ErrorCode;
  readonly message: string;
  readonly fault: Fault;
  readonly details?: JsonObject;
}

export function domainError(
  code: ErrorCode,
  message: string,
  fault: Fault,
  details?: JsonObject,
): DomainError {
  return details === undefined ? { code, message, fault } : { code, message, fault, details };
}

/** A tool failure returned to the model as data. The name is a stable `skill.error.*` code. */
export interface ToolError {
  readonly code: string;
  readonly message: string;
  readonly details?: JsonObject;
}

/**
 * What the model is told when it asks for a skill that does not exist or is not offered to it.
 * Fixed text, so the answer is the same wherever the check happens.
 */
export function missingSkillMessage(name: string): string {
  return `The skill "${name}" is not available. Do not guess another name or work around it: tell the person that this action is not available and what is missing.`;
}
