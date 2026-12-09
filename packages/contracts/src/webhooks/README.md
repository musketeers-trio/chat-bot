# packages/contracts/src/webhooks

> **Built in:** F3 (skill calls), F5 (events)

Shapes that cross the tenant boundary and must stay stable.

## What to build

- Skill-call request body (includes `end_user: { id, attributes }`, signed by the platform, ADR 0010) and response body (`data`, `state_updates`, `messages`).
- Standard Webhooks header names: `webhook-id`, `webhook-timestamp`, `webhook-signature`.

## Rules

- Tolerant reader: tenants may ignore unknown fields, and so must we when a tenant adds some.

Package guide: [../../README.md](../../README.md)
