# packages/domain/src/tenant

> **Built in:** F2

The customer company and its plan limits.

## What to build

- `Tenant` aggregate: id, name, status, data-region (decision 10), retention settings.
- `SigningCredential` metadata: key id, scopes, mode `test | live`, status, previous-secret grace deadline, revoked-at. The secret is never in the domain; an adapter stores it encrypted.
- `EndUserIdentity` and `EndUserToken` metadata (F2-F3): the tenant's own id for the user, bounded attributes, expiry, revoked-at. Issued by the platform after a signed tenant call (ADR 0010).

## Rules

- Scopes are an explicit closed set, not free-form strings.
- Test and live are different keys with different signing secrets.

Package guide: [../../README.md](../../README.md)
