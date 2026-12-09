# packages/evals/src

Source of `@chatbot/evals`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                        | Built in | Purpose                                                                |
| --------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| [`graders/`](graders/README.md)               | F4       | Scoring.                                                               |
| [`harness/`](harness/README.md)               | F1       | Runs scripted conversations against the real engine with the fake LLM. |
| [`redteam/`](redteam/README.md)               | F4       | Adversarial test configuration.                                        |
| [`reporters/`](reporters/README.md)           | F4, F11  | Output of eval runs.                                                   |
| [`simulated-user/`](simulated-user/README.md) | F4       | An LLM that plays the end user in multi-turn scenarios.                |
| [`suites/`](suites/README.md)                 | F4       | Capability and regression suites.                                      |
