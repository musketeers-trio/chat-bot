# packages/adapters-crypto/src/envelope

> **Built in:** F2

Envelope encryption for tenant secrets.

## What to build

- AES-256-GCM with a fresh data key per credential and a 96-bit random nonce.
- AAD = `tenant_id` + `credential_id`, so ciphertexts cannot be swapped between tenants.
- Stored blob: ciphertext, iv, tag, wrapped data key, kek id, version.
- Short-lived data-key cache in the worker to respect KMS quotas.

## Rules

- Use `node:crypto` only. No hand-rolled primitives.
- Decrypt only inside the worker, only for the call that needs it.

Package guide: [../../README.md](../../README.md)
