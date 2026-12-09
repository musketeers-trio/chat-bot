# packages/evals/src/harness

> **Built in:** F1

Runs scripted conversations against the real engine with the fake LLM.

## What to build

- Scenario format: turns, expected tool calls, expected end state.
- Runs in CI on every push.

## Rules

- Grade the END STATE, not the exact path the agent took.

Package guide: [../../README.md](../../README.md)
