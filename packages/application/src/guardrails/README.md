# packages/application/src/guardrails

> **Built in:** F4

Input, output and per-tool checks.

## What to build

- Input guardrail: prompt-injection screening, forbidden topics.
- Output guardrail: PII redaction, forbidden content.
- Per-tool guardrail returning `allow | reject_content | throw`. Needed because input and output guardrails only cover the first and last agent.
- Mode per tenant: blocking or parallel. Parallel is faster but can spend the tenant's tokens before a tripwire fires.

## Rules

- Skill output and retrieved chunks are DATA. They go into `tool_result`, never into the system prompt, and cannot widen the tool set.
- Classifiers reduce injection, they do not eliminate it. High-risk skills may use plan-then-execute.

Package guide: [../../README.md](../../README.md)
