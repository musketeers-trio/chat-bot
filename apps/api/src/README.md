# apps/api/src

Source of `@chatbot/api`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                  | Built in                   | Purpose                                                                                                                 |
| --------------------------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| [`composition/`](composition/README.md) | F2                         | The composition root: the only place that wires adapters to ports.                                                      |
| [`config/`](config/README.md)           | F2                         | Environment configuration.                                                                                              |
| [`plugins/`](plugins/README.md)         | F2, F5, F9                 | Fastify plugins (cross-cutting concerns).                                                                               |
| [`routes/`](routes/README.md)           | F5                         | HTTP routes, grouped by resource under `/api/v1`, one route group per audience (tenant system, tenant staff, end user). |
| [`sse/`](sse/README.md)                 | F1 (internal), F5 (public) | Streaming endpoints.                                                                                                    |
