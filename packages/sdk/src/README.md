# packages/sdk/src

Source of `@chatbot/sdk`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                              | Built in | Purpose                                         |
| ----------------------------------- | -------- | ----------------------------------------------- |
| [`client/`](client/README.md)       | F5       | Typed API client generated from `contracts`.    |
| [`skills/`](skills/README.md)       | F5       | Helpers for tenants to define and serve skills. |
| [`streaming/`](streaming/README.md) | F5       | SSE consumption.                                |
| [`webhooks/`](webhooks/README.md)   | F5       | Signature verification for tenants.             |
