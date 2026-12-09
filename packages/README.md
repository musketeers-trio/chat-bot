# packages

Libraries shared by the apps. Each one is an internal workspace package: `exports` points at `src/index.ts`, so there is no build step during development.

| Package                  | Role                             | Built in |
| ------------------------ | -------------------------------- | -------- |
| `domain`                 | Pure business model              | F1-F8    |
| `ports`                  | Interfaces and contract tests    | F1-F6    |
| `contracts`              | Public API shapes                | F3, F5   |
| `application`            | Use cases, agent loop            | F1-F7    |
| `adapters-llm`           | LLM providers                    | F1-F3    |
| `adapters-skills`        | Skill executors                  | F3, F7   |
| `adapters-egress`        | Outbound HTTP, signing, webhooks | F3, F5   |
| `adapters-persistence`   | Postgres and Redis               | F1-F9    |
| `adapters-queue`         | BullMQ                           | F1-F9    |
| `adapters-crypto`        | Secrets                          | F2       |
| `adapters-observability` | Traces, metrics, logs            | F1-F2    |
| `evals`                  | Quality gate                     | F1, F4   |
| `sdk`                    | Tenant SDK                       | F5       |

## Adding a package

1. Copy the layout of an existing one: `package.json`, `tsconfig.json`, `src/index.ts`, `src/index.test.ts`, `README.md`.
2. Add a boundary rule in `.dependency-cruiser.cjs`. A package without a rule is a hole in the architecture.
3. Decide its `types` in `tsconfig.json`: `[]` for pure packages, `["node"]` for adapters.
4. Write its README before its code: phase, allowed imports, how to implement, done-when.

Allowed dependency direction is in the root [README.md](../README.md) and ADR 0002.
