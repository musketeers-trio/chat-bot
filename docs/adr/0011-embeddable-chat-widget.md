# 0011. Embeddable chat widget served by the platform

- **Status:** Proposed
- **Date:** 2026-12-15

## Context

A host platform wants our bot inside its product without building or connecting its own chat UI. We ship the chat; the host does the minimum work. All logic stays on our side: the bot configuration and versions, the conversation context and memory, the registered skills, and who is talking.

This pulls the F10 widget forward (`phases-and-decisions.md`, F10). The user accepted that on 2026-12-15.

Today the API is server to server: a company calls with its `mk_live_` key and sends `end_user` in the body (`apps/api/src/app.ts`, `authenticate` and `endUserIdOf`). A browser cannot call it without exposing that key. [ADR 0010](0010-end-user-identity-platform-tokens.md) already decided that the platform issues an end-user token after a signed tenant call, and left the token format, lifetime and refresh open. This ADR closes those three and decides how the widget is delivered.

Constraints that apply: one token per audience, audience derived by the server (ADR 0009); no anonymous route writes to the database (conventions, rule 12); no fallback to platform LLM keys (ADR 0008); a resource outside the caller's scope is 404.

## Decision

1. **The host is a company in our console.** We register its bot, skills and LLM keys there. The host registers nothing and exposes no skill endpoint. (decided by the user, 2026-12-15)
2. **Delivery: a loader script plus an iframe served from our domain.** The host pastes one `<script>` tag. The script creates the iframe. The chat runs inside it, so our CSS and JavaScript never mix with the host's, and we update the chat without the host redeploying. (proposal)
3. **Where it lives.** The loader is a small static file. The iframe page is a route of the existing frontend (`chat-bot-frontend`), which already has run events and approvals. No new UI stack. (proposal)
4. **Identity, first mode: identified.** The host backend makes one signed call to `POST /api/v1/end-user-tokens` (ADR 0010) and hands the token to the page. This is the only development the host does. The SDK gets a `mintEndUserToken` helper so it is a few lines.
5. **Token format: opaque random string, stored hashed.** Revocation is a lookup and nothing about the token can be read from the outside. A signed self-contained token would be stateless but could not be revoked before it expires. (proposal; closes the open item in ADR 0010)
6. **Lifetime and refresh: 15 minutes, no refresh token in the browser.** When the token is about to expire, the iframe asks the host page through `postMessage` (`token:expired`), the host page asks its own backend for a new one, and answers with `token:update`. A long-lived refresh secret in a browser is the thing we are avoiding. (proposal; closes the open item in ADR 0010)
7. **The token reaches the iframe only through `postMessage`,** never through the URL, a cookie or storage. Both sides check `event.origin` against the company's allowed origins. (proposal)
8. **Allowed origins are per company,** stored with the company's embed configuration. The server answers `Content-Security-Policy: frame-ancestors` with that list for the iframe page, and CORS allows only those origins for the end-user routes. A global allow-list is not used. (proposal)
9. **Streaming with a token.** `EventSource` cannot send an `Authorization` header, so the iframe reads the event stream with `fetch` and resumes with `Last-Event-ID`, which the API already accepts. A dropped connection never cancels a run (rule 3). (proposal)
10. **Embed configuration** is a tenant table with row-level security and an audit row on every change: bot alias, theme, greeting, allowed origins. (proposal)
11. **Reserved now so the second mode needs no rewrite.** The token carries a `kind` (`identified` or `guest`); only `identified` is built. Every end-user route reads the identity through one function. A skill will declare whether it requires identity; a guest would see only the skills that do not. The policy can only restrict, never widen (rule 5).

## Consequences

- The host needs one backend endpoint. In exchange, the bot knows who is talking and a skill can act for that person with a signed identity.
- The token endpoint is a sensitive flow. It needs tests for replay of the minting call, expired token, cross-tenant token and cross-audience access (ADR 0010), plus an origin that is not allowed.
- The widget touches a second repository. The frontend route and the platform changes must be released in a compatible order.
- Cost is bounded per end user and per company, so one embedded page cannot drain the company's LLM quota. The limits are decided with the implementation. (open)
- The host company needs its own LLM keys (ADR 0008).

## Open

- **Guest mode** (no host backend): needs its own ADR. Proposal to check there: a signed, stateless guest token, so the route that issues it writes nothing and rule 12 holds. Not decided.
- **Signature scheme of the minting call.** ADR 0010 says HMAC. The API today authenticates tenant calls with a bearer key (`authenticate` in `app.ts`). The minting endpoint uses whichever the tenant-system route group uses when it is built, and the Phase 2 signature ADR still decides it.
- Loader versioning: a pinned path per major version or a floating one.
- Iframe or web component. This ADR picks the iframe; a web component is not ruled out for a later, host-styled variant.
- Who approves a sensitive action when the end user is the one talking (decision 3 in `phases-and-decisions.md`).
