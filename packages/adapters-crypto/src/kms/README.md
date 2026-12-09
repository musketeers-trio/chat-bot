# packages/adapters-crypto/src/kms

> **Built in:** F2

Key-encryption-key providers.

## What to build

- `KmsProvider` implementation for the chosen cloud (decision 10, data residency, pending).
- Wrap and unwrap data keys. Key rotation by re-wrapping.

## Rules

- The master key never lives in the database.

Package guide: [../../README.md](../../README.md)
