# packages/adapters-llm/src

Source of `@chatbot/adapters-llm`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                    | Built in | Purpose                                                  |
| ----------------------------------------- | -------- | -------------------------------------------------------- |
| [`anthropic/`](anthropic/README.md)       | F2       | Claude through the tenant's own key.                     |
| [`capabilities/`](capabilities/README.md) | F2       | Per-model capability matrix.                             |
| [`fake/`](fake/README.md)                 | F1       | Deterministic LLM for tests, evals and CI.               |
| [`mapping/`](mapping/README.md)           | F2-F3    | Canonical items and tool definitions to provider shapes. |
| [`openai/`](openai/README.md)             | F2       | OpenAI through the tenant's own key.                     |
| [`pricing/`](pricing/README.md)           | F2       | Versioned price table.                                   |
