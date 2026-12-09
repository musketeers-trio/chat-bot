# packages/adapters-llm/src/pricing

> **Built in:** F2

Versioned price table.

## What to build

- Price per million tokens for input, cache read, output, reasoning, per model.
- A `pricing.version` stamped on every usage record.

## Rules

- Prices change. Old turns keep the version they were computed with.

Package guide: [../../README.md](../../README.md)
