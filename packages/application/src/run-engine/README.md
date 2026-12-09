# packages/application/src/run-engine

> **Built in:** F1

The agent loop as a durable state machine.

## What to build

- `executeRun(runId)`: load run, build context, call the model, execute tool calls, persist each step, repeat until a stop condition.
- Stop conditions: final answer, `maxSteps`, token budget, total timeout, cancel, approval needed.
- Persist-then-act: write the step intent BEFORE the side effect, using `runId + stepIndex + callId` as the idempotency key.
- Tool errors go back to the model as `tool.error` data, with a retry cap per tool and per run.

## Rules

- Killing the worker mid-run and restarting it must not duplicate any effect.
- No framework imports. Everything arrives through constructor-injected ports.

## Done when

- A run with 3 simulated tool calls completes; a run killed after step 2 resumes at step 3.

Package guide: [../../README.md](../../README.md)
