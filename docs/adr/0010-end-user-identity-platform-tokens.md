# 0010. End-user identity through platform-issued tokens

- **Status:** Accepted (decision 4, 2026-12-09)
- **Date:** 2026-12-09

## Context

A skill must know whose order or account it is acting on. Without a verified identity, a skill can act for the wrong person (OWASP ASI03, BOLA). The team API standard ([ADR 0009](0009-adopt-api-standard.md)) requires one token per audience, an audience derived by the server and never accepted from the client, HMAC for third-party systems, and no anonymous route that writes to the database.

Options considered: a JWT signed by the tenant and verified against its JWKS; a claim signed with the tenant's shared HMAC secret; a token issued by our API after a signed tenant call.

## Decision

The platform issues the end-user token.

1. The tenant's **backend** calls `POST /api/v1/end-user-tokens` in the tenant-system route group. The call is HMAC-signed like every tenant call and carries `Idempotency-Key`. Body (names are a proposal): the tenant's own id for the user (`external_id`), a bounded set of `attributes`, and optionally the bot alias.
2. We return a **short-lived token** with audience `end_user`, bound to the tenant and that external id. Proposed default lifetime: 15 minutes; the tenant backend mints a new one when needed. Tokens can be revoked.
3. The browser or widget holds only this token. It never holds a tenant signing secret. The end-user route group accepts only end-user tokens. One token, one audience.
4. The end-user scope service returns only that user's conversations. Anything else is 404, not 403.
5. When a skill is called, the platform signs the request and includes the identity as `end_user: { id, attributes }` in the signed body. A skill that verifies the signature can trust the identity; a client cannot inject it.
6. Wrong, expired and revoked tokens all answer the same `UNAUTHENTICATED`, so token state cannot be probed.
7. Attributes come only from the signed backend call, never from the end user. The tenant is the authority on its own users. Their size is capped and they are treated as personal data (retention and erasure apply, Phase 9).
8. Rate limits apply per token and per tenant. No anonymous write route exists, which also fixes how the Phase 10 widget authenticates.

## Consequences

- One extra signed call per end-user session. In exchange there is no JWKS to host, no key to rotate on the tenant side beyond the existing signing credential, and no shared secret that can mint users.
- The tenant backend is trusted to vouch for its own users. If its signing credential leaks, an attacker can mint tokens for any of that tenant's users, but not for another tenant's. Rotation with a grace window (ADR 0009) bounds the damage.
- The token endpoint is a sensitive flow: it needs its own tests (replay of the minting call, expired token, cross-tenant token, cross-audience access).

## Open

- Token format: opaque random string stored hashed (revocable by lookup) or a token signed by us. Decide in the Phase 2 ADR together with the request-signature scheme.
- Default lifetime and refresh behavior.
- Who approves sensitive actions: the end user or a tenant operator (decision 3).
