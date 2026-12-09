# packages/contracts/src

Source of `@chatbot/contracts`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                            | Built in                                                 | Purpose                                                                                                   |
| --------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`errors/`](errors/README.md)     | F5 (shape fixed earlier, in F2, with the first endpoint) | The single error envelope and the registry of error codes (ADR 0009, team API standard sections 2 and 3). |
| [`events/`](events/README.md)     | F1 (internal shape), F5 (public)                         | Event payloads for SSE and outbound webhooks.                                                             |
| [`v1/`](v1/README.md)             | F5                                                       | Public REST request and response schemas, in Zod.                                                         |
| [`webhooks/`](webhooks/README.md) | F3 (skill calls), F5 (events)                            | Shapes that cross the tenant boundary and must stay stable.                                               |
