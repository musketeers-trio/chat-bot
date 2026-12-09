# packages/evals/src/suites

> **Built in:** F4

Capability and regression suites.

## What to build

- Regression suite: should pass about 100%, gates merges.
- Capability suite: starts low, measures progress.
- Start with 20-50 cases per pilot tenant, taken from real failures.

## Rules

- Metric `pass^k` with k = 3 for customer-facing behavior: the case must pass all 3 tries.

Package guide: [../../README.md](../../README.md)
