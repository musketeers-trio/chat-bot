# .github/workflows

## `ci.yml`

| Job       | Runs                                                           | Blocks merge |
| --------- | -------------------------------------------------------------- | ------------ |
| `check`   | `pnpm lint`, `format:check`, `typecheck`, `deps:check`, `test` | Yes          |
| `compose` | `docker compose config --quiet`                                | Yes          |
| `audit`   | `pnpm audit --audit-level high`                                | Recommended  |

pnpm comes from Corepack, which reads `packageManager` in `package.json`, so CI uses the same pinned version as local development. Node comes from `.nvmrc`.

**Not run yet.** The project is not a git repository, so this workflow has never executed. The first PR is the real test; fix the workflow, not the checks, if it fails for environment reasons.

## Planned additions

- F1: evals harness with the fake LLM as a job.
- F2: Postgres and Redis service containers for integration tests and the RLS catalog test.
- F4: red-team job and the `pass^3` regression gate.
- F9: image build, deployment with rollback.
