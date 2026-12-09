# packages/adapters-persistence/src/postgres/repositories

> **Built in:** F1-F6

Repository implementations.

## What to build

- One class per port. Return domain objects through explicit mappers.
- Run the shared contract suites from `@chatbot/ports/testing` against a real Postgres.

## Rules

- No query leaves this folder. No raw SQL in use cases.

Package guide: [../../../README.md](../../../README.md)
