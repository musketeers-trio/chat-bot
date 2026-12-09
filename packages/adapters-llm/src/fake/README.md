# packages/adapters-llm/src/fake

> **Built in:** F1

Deterministic LLM for tests, evals and CI.

## What to build

- `FakeLlmProvider` driven by scripts: a list of turns, each producing text, tool calls, an error or a long stream.
- Scripts for: plain answer, one tool, chained tools, tool failure, step limit reached, requires approval.

## Rules

- No randomness, no network.
- It must pass the same `LlmProvider` contract tests as the real adapters.

Package guide: [../../README.md](../../README.md)
