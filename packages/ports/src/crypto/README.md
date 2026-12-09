# packages/ports/src/crypto

> **Built in:** F2

Secrets handling.

## What to build

- `EnvelopeEncryptor.encrypt(plaintext, aad)` and `decrypt(blob, aad)`.
- `RequestSignatureVerifier`: verifies a tenant's HMAC request signature in constant time over every candidate secret (current and previous).
- `SecretGenerator` for signing secrets (`whsec_` prefix, 24-64 bytes).

## Rules

- The AAD parameter is mandatory, not optional.

Package guide: [../../README.md](../../README.md)
