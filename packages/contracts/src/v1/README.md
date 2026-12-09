# packages/contracts/src/v1

> **Built in:** F5

Public REST request and response schemas, in Zod.

## What to build

- Schemas for conversations, messages, runs, approvals, skills, credentials, bots and versions.
- OpenAPI is generated from these schemas. The published document must match the runtime (contract test).
- The URI prefix `/api/v1` is the version. No version header (ADR 0009). The integrator guide must tell clients to ignore unknown fields and not to assume closed enum sets.

## Rules

- Decoupled from `domain`. The API layer maps between them explicitly.
- v1 is labeled `preview` during Beta.

Package guide: [../../README.md](../../README.md)
