# packages/domain/src/policy

> **Built in:** F4

The two-layer rule system.

## What to build

- `GlobalPolicy` (platform rules) and `TenantPolicy` (tenant rules) value objects.
- `compose(global, tenant)`: the tenant can only restrict. Saving a tenant policy that relaxes a global rule returns an error.
- Rule kinds: forbidden topics, allowed topics, enabled skills, PII redaction, handoff triggers, tone and language.

## Rules

- Property test: for any tenant policy P, `compose(global, P)` is never more permissive than `global` alone.
- Policies are data, evaluated by `application/guardrails`. The domain only composes them.

Package guide: [../../README.md](../../README.md)
