# packages/adapters-crypto/src/signing-credentials

> **Built in:** F2

Tenant request-signing credentials (ADR 0009). Tenants authenticate API calls with HMAC signatures, not bearer keys.

## What to build

- Generate a credential: a key id (public, safe to log) plus a high-entropy secret, shown once.
- Store the secret encrypted with the envelope module. It cannot be hashed, because verifying a signature needs the secret.
- `RequestSignatureVerifier`: recompute the HMAC over the signed parts (method, path, timestamp, body hash) and compare in constant time. **Iterate over every candidate secret** (current and previous) without stopping at the first match, so response time does not reveal which one matched.
- Rotation: the previous secret stays valid for a defined grace window so the tenant can deploy when ready.
- Scopes, mode (`test` or `live`), revocation, and an audit record for every change.

## Rules

- Never log a secret or a signature. Log the key id only.
- The exact scheme (headers, canonical string, timestamp window, grace period) is fixed in the Phase 2 ADR before coding.
- The authentication-attempt limit equals the limit of every other surface of the product.

Package guide: [../../README.md](../../README.md)
