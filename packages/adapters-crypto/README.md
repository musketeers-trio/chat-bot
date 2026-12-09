# @chatbot/adapters-crypto

Protection of tenant secrets: envelope encryption, KMS and local key providers, and platform API-key hashing.

|                 |                                                                  |
| --------------- | ---------------------------------------------------------------- |
| **Layer**       | Adapter (security-critical)                                      |
| **Built in**    | F2 (all), F7 (MCP token vault reuse)                             |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, `node:crypto`, a KMS client |
| **Imported by** | `apps/*`                                                         |

## Structure

```
src/
  envelope/   AES-256-GCM envelope encryption
  kms/        KMS key-encryption-key provider
  local/      development-only key provider
  signing-credentials/   tenant request-signing credentials
```

## How to implement

1. **Envelope (F2).** One fresh data key per credential. AES-256-GCM with a random 96-bit nonce. **AAD = `tenant_id` + `credential_id`**, so a ciphertext cannot be moved to another tenant. Store: ciphertext, iv, tag, wrapped data key, kek id, version.
2. **KMS.** Wrap and unwrap data keys with the master key. Which cloud and region depends on decision 10 (data residency), still open. The master key never lives in the database. Rotation re-wraps; it does not re-encrypt payloads.
3. **Local provider.** KEK from `LOCAL_KEK` (32 random bytes, base64). **Refuse to start when `NODE_ENV=production`.**
4. **Data-key cache.** Short TTL, in the worker only, to respect KMS quotas.
5. **Signing credentials (ADR 0009).** Tenants authenticate with HMAC-signed requests, not bearer keys. A credential is a key id plus a secret. Store the secret **encrypted** (envelope), not hashed, because verifying a signature needs it. Verify in constant time across ALL candidate secrets (current and previous). Rotation keeps the previous secret valid for a defined grace window. Log the key id only.
6. **Generated secrets** for webhook signing: `whsec_` prefix, 24-64 bytes of randomness.

## Rules

- `node:crypto` primitives only. No custom algorithms.
- Plaintext keys exist only in worker memory, only for the call that needs them. They never reach logs, prompts, traces or API responses.
- Only the last four characters and a status are ever displayed.

## Testing

Round-trip tests; tamper tests (changed ciphertext, tag or AAD must fail); swap test (credential encrypted for tenant A must not decrypt for tenant B); local provider refuses production; a scan of captured logs for key patterns finds nothing.

## Done when (F2)

- Rotating a key does not interrupt in-flight runs.
- The AAD swap test fails closed.
