# packages/domain/src/credential

> **Built in:** F2 (+F7 MCP tokens)

Metadata of the tenant's own secrets. Never the secrets.

## What to build

- `LlmCredential`: provider, alias, `default` flag, last four characters, status `active | invalid | expired | rate_limited`, last-used-at.
- Several credentials per provider are allowed, picked by alias.
- Replacement rule: a new key is validated live before it replaces the old one. If validation fails the old one stays.

## Rules

- The domain holds ciphertext references at most. It never sees plaintext keys.
- There is no platform fallback key. No usable credential means an explicit `TenantKeyMissing` error (ADR 0008).

Package guide: [../../README.md](../../README.md)
