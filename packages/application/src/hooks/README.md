# packages/application/src/hooks

> **Built in:** F4

Lifecycle extension points.

## What to build

- `beforeIncoming`, `afterIncoming`, `beforeLlm`, `afterLlmStep`, `beforeToolCall`, `afterToolCall`, `beforeOutgoing`, `afterTurnEnd` (receives usage and cost).
- Hooks are platform-internal in F4. Tenant-defined hooks are out of scope.

## Rules

- Hooks cannot relax policy. They run after the policy engine, never instead of it.

Package guide: [../../README.md](../../README.md)
