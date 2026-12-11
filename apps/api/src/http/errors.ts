import type { DomainError, ErrorCode } from "@chatbot/domain";

/** Thrown by routes. The central error handler is the only place that builds the envelope. */
export class ApiError extends Error {
  constructor(readonly domain: DomainError) {
    super(domain.message);
  }
}

const STATUS: Readonly<Record<ErrorCode, number>> = {
  VALIDATION_FAILED: 422,
  APPROVAL_INVALID: 422,
  APPROVAL_ALREADY_DECIDED: 409,
  CONFLICT: 409,
  RATE_LIMIT_EXCEEDED: 429,
  UNAUTHENTICATED: 401,
  RESOURCE_NOT_FOUND: 404,
  RUN_LIMIT_EXCEEDED: 422,
  INVALID_STATE_TRANSITION: 409,
  LLM_KEY_INVALID: 502,
  LLM_NOT_CONFIGURED: 422,
  LLM_QUOTA_EXCEEDED: 502,
  LLM_PROVIDER_UNAVAILABLE: 502,
  INTERNAL_ERROR: 500,
};

export const statusFor = (code: ErrorCode): number => STATUS[code];
