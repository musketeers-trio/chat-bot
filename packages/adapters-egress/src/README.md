# packages/adapters-egress/src

Source of `@chatbot/adapters-egress`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                            | Built in | Purpose                             |
| ------------------------------------------------- | -------- | ----------------------------------- |
| [`signing/`](signing/README.md)                   | F3       | Standard Webhooks signing.          |
| [`ssrf/`](ssrf/README.md)                         | F3       | The SSRF-safe outbound HTTP client. |
| [`webhook-delivery/`](webhook-delivery/README.md) | F5       | Outbound event webhooks to tenants. |
