# packages/application/src

Source of `@chatbot/application`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                | Built in      | Purpose                                                      |
| ------------------------------------- | ------------- | ------------------------------------------------------------ |
| [`guardrails/`](guardrails/README.md) | F4            | Input, output and per-tool checks.                           |
| [`hooks/`](hooks/README.md)           | F4            | Lifecycle extension points.                                  |
| [`run-engine/`](run-engine/README.md) | F1            | The agent loop as a durable state machine.                   |
| [`services/`](services/README.md)     | F1-F6         | Reusable logic that is not a use case.                       |
| [`use-cases/`](use-cases/README.md)   | F1 and onward | One file per use case, each a thin orchestration over ports. |
