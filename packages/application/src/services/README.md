# packages/application/src/services

> **Built in:** F1-F6

Reusable logic that is not a use case.

## What to build

- Context-window management: token budget over history plus tool outputs, with compaction (F1, refined F6).
- Cost accounting: tokens times a versioned price table, stored per turn with `pricing.version` (F2).
- Capability checks: reject a bot configuration the chosen model cannot run (F2).
- Approval-token signing and verification, bound to tool name, `callId` and input hash (F3).

## Rules

- Pure where possible. Anything with I/O goes through a port.

Package guide: [../../README.md](../../README.md)
