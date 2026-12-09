# packages/domain/src

Source of `@chatbot/domain`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                    | Built in                       | Purpose                                                                                         |
| ----------------------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------- |
| [`approval/`](approval/README.md)         | F3                             | Human approval of sensitive tool calls.                                                         |
| [`bot/`](bot/README.md)                   | F6                             | Bots, immutable versions and aliases.                                                           |
| [`conversation/`](conversation/README.md) | F1 (items), F6 (handoff state) | The conversation and its provider-independent message log.                                      |
| [`credential/`](credential/README.md)     | F2 (+F7 MCP tokens)            | Metadata of the tenant's own secrets. Never the secrets.                                        |
| [`knowledge/`](knowledge/README.md)       | F8 (optional)                  | Knowledge-base model, if RAG enters scope (decision 1).                                         |
| [`memory/`](memory/README.md)             | F6                             | Memory scopes and their lifetimes.                                                              |
| [`policy/`](policy/README.md)             | F4                             | The two-layer rule system.                                                                      |
| [`run/`](run/README.md)                   | F1                             | A run is one execution of the agent loop for one incoming message. It is the central aggregate. |
| [`shared/`](shared/README.md)             | F1 (+F2 usage and cost)        | Building blocks every aggregate uses.                                                           |
| [`skill/`](skill/README.md)               | F3                             | What a tenant exposes to the bot.                                                               |
| [`tenant/`](tenant/README.md)             | F2                             | The customer company and its plan limits.                                                       |
