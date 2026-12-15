# docs/adr

Architecture Decision Records. One short file per decision, numbered, never rewritten: a changed decision gets a new ADR that supersedes the old one.

## Index

| #                                                 | Decision                                                                  | Status            | Open question                       |
| ------------------------------------------------- | ------------------------------------------------------------------------- | ----------------- | ----------------------------------- |
| [0001](0001-record-architecture-decisions.md)     | Record architecture decisions                                             | Accepted          | -                                   |
| [0002](0002-monorepo-and-hexagonal-boundaries.md) | Monorepo, TypeScript, hexagonal boundaries                                | Proposed          | Publish the SDK to npm?             |
| [0003](0003-tenancy-with-row-level-security.md)   | Shared tables with row-level security                                     | Proposed          | Dedicated tier for big tenants (#8) |
| [0004](0004-runs-decoupled-from-http.md)          | Runs decoupled from HTTP, queue workers                                   | Accepted          | Decision 11 closed                  |
| [0005](0005-provider-independent-item-log.md)     | Provider-independent item log                                             | Proposed          | -                                   |
| [0006](0006-mcp-target-version.md)                | MCP target version 2026-07-28                                             | Proposed          | SDK version that implements it      |
| [0007](0007-api-versioning-and-errors.md)         | Idempotency, outbound webhooks (versioning and errors superseded by 0009) | Partly superseded | -                                   |
| [0008](0008-no-platform-key-fallback.md)          | No fallback to platform LLM keys                                          | Proposed          | Data residency (#10)                |
| [0009](0009-adopt-api-standard.md)                | Adopt the team API standard                                               | Accepted          | Decision 4, signature scheme        |
| [0010](0010-end-user-identity-platform-tokens.md) | End-user identity through platform-issued tokens                          | Accepted          | Token format, lifetime              |
| [0011](0011-embeddable-chat-widget.md)            | Embeddable chat widget served by the platform                             | Proposed          | Guest mode, signature scheme        |

## Writing a new ADR

Copy the shape of 0001: Status, Date, Context, Decision, Consequences, and an Open section if something is undecided. Add a row above. Phase 0 is done when none of the rows above says `Proposed`.

Decision numbers in the last column refer to the open decisions in `reports/Plataformas de chatbot de referencia.md`, section 4.
