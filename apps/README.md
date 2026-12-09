# apps

Deployable processes. They are the outermost layer: the only code that wires adapters to ports.

| App      | Role                                           | Built in       |
| -------- | ---------------------------------------------- | -------------- |
| `api`    | Public HTTP API: auth, validation, SSE         | F2, F5, F9     |
| `worker` | Executes runs, delivers webhooks, resumes runs | F1, F3, F5, F6 |

## Rules

- `api` and `worker` never import each other. They communicate through the queue (Redis) and the event bus.
- Each app has its own `composition/` folder. Do not share a composition root until duplication actually hurts.
- Only the worker decrypts tenant LLM keys.
- Only `config/` reads `process.env`.
- Business logic lives in `packages/application`, not here.

## Production builds

Apps run from TypeScript sources in development. Bundling and container images arrive in Phase 9 with deployment.
