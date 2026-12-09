# packages/ports/src

Source of `@chatbot/ports`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                      | Built in                            | Purpose                                                    |
| ------------------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| [`crypto/`](crypto/README.md)               | F2                                  | Secrets handling.                                          |
| [`egress/`](egress/README.md)               | F3                                  | Outbound HTTP to tenant-controlled URLs.                   |
| [`events/`](events/README.md)               | F1                                  | The per-run event bus behind SSE and webhooks.             |
| [`llm/`](llm/README.md)                     | F1 (interface), F2 (real providers) | The only door to a language model.                         |
| [`observability/`](observability/README.md) | F1                                  | Tracing, logging and metrics without naming a vendor.      |
| [`persistence/`](persistence/README.md)     | F1-F6                               | Repositories and the unit of work.                         |
| [`platform/`](platform/README.md)           | F1                                  | Ambient things the domain must not touch directly.         |
| [`queue/`](queue/README.md)                 | F1                                  | Decoupling the HTTP request from run execution.            |
| [`skills/`](skills/README.md)               | F3 (HTTP), F7 (MCP)                 | Executing a tenant skill.                                  |
| [`testing/`](testing/README.md)             | F1                                  | Contract-test factories every adapter runs against itself. |
