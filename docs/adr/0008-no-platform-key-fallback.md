# 0008. No fallback to platform LLM keys

- **Status:** Proposed
- **Date:** 2026-12-09

## Context

The product decision is that every tenant uses its own LLM keys (BYOK), "never ours". Some gateways, such as Vercel AI Gateway by default, fall back to their own provider keys when the customer's key fails, and charge to disable it.

## Decision

The platform never uses its own provider keys for a tenant's traffic.

- No usable credential means an explicit tenant-fault error (`TenantKeyMissing`, `TenantKeyInvalid`, `TenantQuotaExceeded`).
- Keys are encrypted with AES-256-GCM under a per-credential data key wrapped by a KMS key. AAD is `tenant_id` plus `credential_id`.
- A key is validated with a cheap live call when created or replaced. If validation fails, the previous key stays.
- Keys are decrypted only inside the worker and only for the call that needs them. They never appear in logs, prompts, traces or API responses. Only the last four characters and a status are shown.
- Platform evals and CI use the fake LLM or a separate internal key that never serves tenant traffic (decision 2).

## Consequences

- BYOK changes what must be measured: guardrails, retries, evals and public endpoints all spend the tenant's money, so per-turn cost, quotas and abuse limits are MVP concerns.
- The data processing agreement must state who is responsible for the LLM provider under BYOK.

## Open

Data residency (decision 10) decides which KMS and which region. It must be decided before Phase 9 and affects the sub-processor list.
