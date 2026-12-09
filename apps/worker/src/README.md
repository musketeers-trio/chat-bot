# apps/worker/src

Source of `@chatbot/worker`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                  | Built in   | Purpose                           |
| --------------------------------------- | ---------- | --------------------------------- |
| [`composition/`](composition/README.md) | F1         | Worker composition root.          |
| [`config/`](config/README.md)           | F1         | Worker environment configuration. |
| [`processors/`](processors/README.md)   | F1, F5, F6 | Queue processors.                 |
