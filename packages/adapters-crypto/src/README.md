# packages/adapters-crypto/src

Source of `@chatbot/adapters-crypto`. Package guide: [../README.md](../README.md).

`index.ts` is a Phase 0 placeholder that exports `moduleInfo`; `index.test.ts` is its smoke test. Replace both as the phases below are implemented.

| Folder                                                  | Built in | Purpose                                                                                                              |
| ------------------------------------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------- |
| [`envelope/`](envelope/README.md)                       | F2       | Envelope encryption for tenant secrets.                                                                              |
| [`kms/`](kms/README.md)                                 | F2       | Key-encryption-key providers.                                                                                        |
| [`local/`](local/README.md)                             | F2       | Development-only key provider.                                                                                       |
| [`signing-credentials/`](signing-credentials/README.md) | F2       | Tenant request-signing credentials (ADR 0009). Tenants authenticate API calls with HMAC signatures, not bearer keys. |
