# packages/ports/src/testing

> **Built in:** F1

Contract-test factories every adapter runs against itself.

## What to build

- `describeLlmProviderContract(factory)`, `describeRunQueueContract(factory)`, `describeEventBusContract(factory)`, repository contracts, and so on.
- Fake `Clock` and `IdGenerator`.

## Rules

- Exported as `@chatbot/ports/testing`. This is the only place in `ports` allowed to import `vitest`.
- If an adapter cannot pass the contract, the contract or the adapter is wrong. Never skip.

Package guide: [../../README.md](../../README.md)
