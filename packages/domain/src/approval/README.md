# packages/domain/src/approval

> **Built in:** F3

Human approval of sensitive tool calls.

## What to build

- `Approval` entity: run, `callId`, tool name, input hash, status, decided-by, expires-at.
- Policy per skill: `always`, `never` or a predicate over the arguments. The predicate is re-evaluated when the run resumes.
- Single-use semantics: an approval can be consumed exactly once.

## Rules

- Fail closed: if the input cannot be interpreted, ask for approval.
- Annotations from an MCP server (`readOnlyHint`, ...) never decide whether approval is needed.

Package guide: [../../README.md](../../README.md)
