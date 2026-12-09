# Operational patterns for a multi-tenant, API-first chatbot platform (BYOK, REST/SSE, HMAC skill webhooks)

Research date: 2026-12-09. All claims cite primary docs fetched on that date unless noted.

## BYOK: how real platforms store and use customer-provided LLM keys

### Takeaway
Production gateways store tenant provider keys server-side in a dedicated secret store, reference them by alias rather than by value, validate them with a live test call on save, and support in-place replacement (rotation) without downtime. Envelope encryption under a KMS root key (AES-256-GCM with AAD) is the standard primitive for doing this yourself.

### Cited Findings
- Cloudflare AI Gateway stores BYOK keys in Cloudflare Secrets Store ("stored securely with Secrets Store"); the page does not describe the cipher. — [Cloudflare AI Gateway BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
- Cloudflare scopes each secret by name `{gateway_id}_{provider_slug}_{alias}` (e.g. `my-gateway_anthropic_default`); a provider can have multiple keys with aliases, `default` is used unless the request sends `cf-aig-byok-alias`. — [Cloudflare AI Gateway BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
- Cloudflare substitutes the stored key only when the client omits the provider auth header; if a provider header is sent, it is forwarded as-is. — [Cloudflare AI Gateway BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
- Cloudflare rotation = edit the entry and replace the key; "applications will immediately start using the new key without any code changes or downtime." Dashboard shows per-key provider, last-used time and status (active/expired/invalid). Deleting a key immediately breaks dependent requests. — [Cloudflare AI Gateway BYOK](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/)
- Vercel AI Gateway: BYOK credentials are team-scoped (shared across projects), up to 10 keys per provider, each with name, Enabled state and ZDR flag; the oldest enabled key is "In Use". — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel tests credentials before saving ("Test API Key"); on "Replace Key" it tests the new credential and keeps the old one if the test fails; it advises keeping the old key valid at the provider for a few minutes because in-flight requests and open realtime WebSocket sessions keep the key they started with. — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel supports request-scoped BYOK (`providerOptions.gateway.byok`), which overrides stored keys for that request. — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel by default falls back to Vercel's own provider keys when a BYOK request fails (billed to the customer's credits); this can be disabled, after which failures surface as errors such as a `403` "No usable BYOK credential for provider 'openai'". With fallback off Vercel charges $0.20 per 1,000 BYOK requests. — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel: BYOK spend is not counted in budgets (metered separately). — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel role matrix: Owner/Member can add/replace/delete keys, Developer can only view; only Owner can mark a key ZDR-compliant. — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Vercel: when Zero Data Retention is enabled, BYOK keys are skipped unless individually marked ZDR-compliant, because BYOK keys run under the customer's own provider agreements. — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Langfuse self-hosting requires `ENCRYPTION_KEY`, a 256-bit key (64 hex chars, `openssl rand -hex 32`), "Used to encrypt sensitive data"; the config page does not specify which fields (LLM keys not explicitly named there). — [Langfuse configuration](https://langfuse.com/self-hosting/configuration)
- Envelope encryption = encrypt data with a data key, then encrypt the data key under another key; the top-level key (KMS key) never leaves the FIPS 140-3 Level 3 HSMs unencrypted; the encrypted data key can be stored alongside the ciphertext. — [AWS KMS cryptography essentials](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html)
- KMS symmetric operations use AES-256-GCM, which authenticates additional authenticated data (AAD); `GenerateDataKey` / `Decrypt` / `ReEncrypt` are the relevant operations; KMS enforces per-second quotas on cryptographic operations. — [AWS KMS cryptography essentials](https://docs.aws.amazon.com/kms/latest/developerguide/kms-cryptography.html)

### Inferences
- Minimum BYOK design implied by these references: store ciphertext + wrapped DEK per key, bind AAD to `tenant_id` + `credential_id` (prevents ciphertext swapping between tenants), decrypt only in the worker that calls the provider, never return the plaintext via API (show last 4 chars + last-used + status), validate with a cheap live call on create/replace.
- KMS quotas imply caching decrypted DEKs/keys briefly in memory rather than calling KMS per chat turn.
- Decide explicitly whether the platform ever falls back to its own keys (Vercel does by default; it has billing and data-agreement consequences).
- Track key health (invalid/expired/rate-limited) and surface it, as both Cloudflare and Vercel do.

### Gaps
- Retool and LangSmith BYOK storage internals were not researched within the tool budget.
- AWS automatic key rotation periods were not on the fetched page; not cited.

## Webhook security: signatures, replay, SSRF, rotation

### Takeaway
Adopt Standard Webhooks (HMAC-SHA256 over `id.timestamp.body`, `whsec_` secrets, multi-signature header for rotation) and treat every tenant URL as hostile: validate resolved IPs, pin the connection to the validated IP, disable redirects, and egress through a filtering proxy.

### Cited Findings
- Standard Webhooks headers: `webhook-id` (stable across retries), `webhook-timestamp` (Unix seconds), `webhook-signature` (space-separated list). — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Signed content `msg_id.timestamp.payload`; v1 = HMAC-SHA256 base64; v2a = Ed25519 over SHA-256 of `endpoint_id.msg_id.timestamp.payload` (recommended for new integrations); v1a deprecated. — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Secrets: random, base64, `whsec_` prefix, 24–64 bytes; asymmetric keys `whsk_` / `whpk_`. — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Rotation: sign with current and old secret simultaneously; consumer accepts any valid signature. Timestamp must be within an "allowable tolerance" (no number given). — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Retry example: immediately, 5s, 5m, 30m, 2h, 5h, 10h, 14h, 20h, 24h (~75.5 h) with exponential backoff + jitter; 2xx = success, 3xx = failure (do not follow), 410 = disable endpoint, 429/502/504 = throttle, honor `Retry-After`; timeouts 15–30 s. — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Payloads ideally < ~20 KB; thin payloads are easier to evolve (thin→full possible, not the reverse). Consumers dedupe on `webhook-id`. SSRF: route outbound through a filtering proxy (e.g. smokescreen) in a private subnet. — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)
- Stripe: `Stripe-Signature: t=...,v1=...`; signed payload `timestamp.rawbody`; HMAC-SHA256; libraries default to 5-minute tolerance; "Don't use a tolerance value of 0"; ignore schemes other than v1 to prevent downgrade; new timestamp+signature on every retry. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- Stripe secret roll: old secret can stay valid up to 7 days, one signature per active secret. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- Stripe retries live events up to 3 days with exponential backoff (sandbox: 3 times over a few hours); does not guarantee ordering; duplicates possible; 3xx treated as failure; requires TLS 1.2+; recommends returning 2xx fast and processing via async queue; must verify against raw body. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- GitHub: `X-Hub-Signature-256: sha256=<hex HMAC-SHA256>`, constant-time compare required; legacy `X-Hub-Signature` uses SHA-1; no timestamp in the signature (no built-in replay window). — [GitHub validating deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
- OWASP SSRF (requests to arbitrary external hosts): allow only http/https; resolve A and AAAA and reject loopback, link-local, private, multicast and special-purpose addresses; "checking DNS answers separately does not prevent DNS rebinding" — connect to the validated IP while keeping Host/SNI; disable redirects; apply policy to retries and fallback connections. — [OWASP SSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)
- OWASP deny-list minimum: 169.254.169.254, metadata.google.internal, fd00:ec2::254, loopback, RFC1918, link-local, IPv6 ULA/link-local, multicast, IPv4-mapped IPv6, NAT64; canonicalize IPv4-mapped addresses before checking; use IMDSv2; network egress firewall/segregation. — [OWASP SSRF Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

### Inferences
- For skill webhooks (synchronous request/response during a chat turn) the retry schedule above does not apply as-is; the platform needs a short timeout budget and a tool-error path back to the LLM, while outbound *event* webhooks use the long async schedule.
- Using `webhook-id` + timestamp tolerance gives replay protection that GitHub's scheme lacks.
- Offering both the Standard Webhooks headers and an official verify helper in the SDK is the low-friction DX path.

### Gaps
- No consensus numeric timestamp tolerance in Standard Webhooks; Stripe's 5 min is the de facto reference.

## Multi-tenancy isolation in Postgres, noisy neighbor, rate limits, idempotency, versioning

### Takeaway
RLS is default-deny but is bypassed by superusers, BYPASSRLS roles and table owners unless FORCE ROW LEVEL SECURITY is set, so the app must connect as a non-owner role. Use Stripe-style idempotency keys for POSTs, date-based or header versioning, and advertise limits with the (still draft) IETF RateLimit headers plus 429/Retry-After.

### Cited Findings
- RLS: once enabled, with no policy "a default-deny policy is used"; superusers and `BYPASSRLS` roles always bypass; table owners bypass unless `ALTER TABLE ... FORCE ROW LEVEL SECURITY`; `TRUNCATE`/`REFERENCES` not subject to RLS. — [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- `USING` filters visible/affected rows, `WITH CHECK` constrains written rows (defaults to USING); permissive policies OR together, `AS RESTRICTIVE` policies AND. — [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- Unique/PK/FK checks always bypass RLS and can create covert channels leaking existence of other tenants' rows; policies with sub-SELECTs can race under READ COMMITTED. — [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- Setting `row_security = off` makes queries error instead of silently filtering — useful for backups/exports. — [PostgreSQL RLS](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)
- Stripe idempotency: `Idempotency-Key` header, up to 255 chars, V4 UUID suggested, never put PII in keys; saves status code + body (including 500s) once execution begins; keys prunable after 24 h; mismatched params on reuse → error; validation failures and concurrent-conflict requests are not saved (retryable); only POST accepts keys. — [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- Stripe API v2 idempotency instead retries failed/partial work to completion. — [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
- Stripe versioning: date-based versions (current `2026-11-18.endive`), monthly non-breaking releases, two major (breaking) releases per year; account default version overridable per request with `Stripe-Version`; webhook endpoints pin their own API version; events are immutable in the version they were generated. — [Stripe versioning](https://docs.stripe.com/api/versioning); [Stripe webhooks](https://docs.stripe.com/webhooks)
- IETF RateLimit headers: draft-ietf-httpapi-ratelimit-headers-12 (20 Nov 2026), not yet an RFC; `RateLimit-Policy` (q quota, qu unit e.g. requests/content-bytes/concurrent-requests, w window, pk partition key) and `RateLimit` (a available, w, pk, c cost); `Retry-After` takes precedence; defines a "quota-exceeded" problem type to pair with 429. — [IETF datatracker](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/)

### Inferences
- With `qu` and `c`, the RateLimit draft can express token-based LLM quotas (cost per request), fitting per-tenant LLM budgets even under BYOK.
- Idempotency matters for "send message" POSTs: a retried chat turn must not double-bill the tenant's BYOK key or double-invoke side-effecting skills.
- Shared-table + `tenant_id` + RLS (FORCE, non-owner app role, `SET LOCAL app.tenant_id` per transaction) is consistent with the docs; FK/unique covert channels argue for tenant-scoped composite unique keys.

### Gaps
- No primary source fetched on noisy-neighbor patterns (per-tenant queues/concurrency caps, connection pool fairness); treat as open.
- No comparison of schema-per-tenant vs RLS benchmarks gathered.

## Human handoff / live inbox (Chatwoot agent bot pattern)

### Takeaway
Chatwoot models handoff purely through conversation status: bot-owned conversations are `pending`; the bot hands off by setting `open`; agents return to the bot by setting `pending` again. Bot tokens are scope-restricted.

### Cited Findings
- Agent bot = name + avatar + webhook URL, attached per inbox; receives `widget_triggered`, `message_created`, `message_updated`. — [Chatwoot agent bots guide](https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots)
- With a bot connected "new conversations are automatically assigned a pending status"; bot hands off via the conversation update API setting status `open`; agent returns conversation to bot by setting `pending`; bot replies via Create Message API; a secret is generated for verifying webhook payloads. — [Chatwoot agent bots guide](https://www.chatwoot.com/hc/user-guide/articles/1677497472-how-to-use-agent-bots)
- Conversation statuses: `open`, `resolved`, `pending`, `snoozed`; `snoozed_until` Unix seconds, if omitted snoozed until contact replies. — [Chatwoot toggle status API](https://developers.chatwoot.com/api-reference/conversations/toggle-status)
- Auth: legacy `api_access_token` header (to be deprecated) and `Authorization: Bearer` from v4.19.0; "Agent bot tokens can access only bot-permitted APIs." — [Chatwoot toggle status API](https://developers.chatwoot.com/api-reference/conversations/toggle-status)
- Chatwoot webhook signature details are only in third-party sources and conflict (HMAC-SHA256 over `timestamp.body` with `sha256=` prefix per one; "not yet stable" per another). — [apis.io Chatwoot listing](https://apis.io/apis/chatwoot/chatwoot-webhooks-api/); [Elest.io blog](https://blog.elest.io/chatwoot-webhooks-build-custom-chatbots-and-integrate-with-your-crm/)

### Inferences
- A chatbot API platform needs: a status field on conversations (bot / human / resolved / snoozed), a rule that the bot stops generating while status is human-owned, a handoff event to tenants, and an API to return control to the bot.

### Gaps
- Botpress open-source handoff/HITL details were not researched within budget.
- Official Chatwoot webhook signature format unconfirmed.

## Public API developer experience

### Takeaway
Use RFC 9457 problem+json errors, Stripe-style test/live separation with distinct webhook secrets, versioned and pinned event payloads, and a public session-based chat API similar to Typebot's.

### Cited Findings
- RFC 9457 (obsoletes RFC 7807): `application/problem+json`; members `type` (URI, default `about:blank`), `title`, `status`, `detail`, `instance`; extension members allowed and must be ignored if unknown; don't expose stack dumps. — [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457.html)
- Stripe: each endpoint has a distinct signing secret for test vs live; sandbox events carry a fake `v0` signature; CLI `stripe listen` forwards events locally; Dashboard resend up to 15 days, CLI up to 30 days. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- Stripe offers thin vs snapshot event payloads; recommends thin for new integrations. — [Stripe webhooks](https://docs.stripe.com/webhooks)
- Typebot: protected endpoints use `Authorization: Bearer <token>` created under account settings. — [Typebot authentication](https://docs.typebot.com/api-reference/authentication)
- Typebot `POST /v1/typebots/{publicId}/startChat` declares no security (public); returns `sessionId` for subsequent `/continueChat`, plus `messages`, `input`, `clientSideActions`; supports `prefilledVariables`, `isStreamEnabled`, `isOnlyRegistering`, `textBubbleContentFormat` (`richText`|`markdown`). — [Typebot startChat](https://docs.typebot.com/api-reference/chat/start-chat)

### Inferences
- Public, unauthenticated chat-start endpoints (Typebot pattern) need separate per-bot/per-IP rate limits and abuse controls, especially under BYOK where abuse spends the tenant's own LLM money.

### Gaps
- Pagination conventions (cursor vs offset) and SDK generation tooling were not sourced in this pass.

## Data protection: retention, deletion/export, audit, GDPR

### Takeaway
A multi-tenant chatbot platform is typically the tenant's GDPR processor: it must act on documented instructions, flow-down to sub-processors (including LLM providers), help with data-subject requests, and delete or return data at contract end.

### Cited Findings
- Art. 17: erasure "without undue delay" on listed grounds (no longer necessary, consent withdrawn, objection, unlawful processing, legal obligation, child ISS data); exceptions include legal obligations and legal claims. — [GDPR Art. 17](https://gdpr-info.eu/art-17-gdpr/)
- Art. 28: processor acts on documented instructions; needs written authorisation for sub-processors and remains fully liable for them; assists with data subject requests and Art. 32–36 duties; at end of service deletes or returns all personal data; supports audits. — [GDPR Art. 28](https://gdpr-info.eu/art-28-gdpr/)
- Vercel treats BYOK keys as operating under the customer's own provider agreements (relevant to which data-retention terms apply to prompts). — [Vercel BYOK](https://vercel.com/docs/ai-gateway/authentication-and-byok/byok)
- Standard Webhooks notes thin payloads make data access easier to audit. — [Standard Webhooks spec](https://github.com/standard-webhooks/standard-webhooks/blob/main/spec/standard-webhooks.md)

### Inferences
- Required capabilities: per-tenant configurable retention for conversations/messages, delete-by-end-user (contact) and export-by-end-user APIs, tenant offboarding deletion, audit log of admin actions (key create/replace/delete, webhook secret rotation, handoffs), and a sub-processor list. Under BYOK the LLM provider is arguably the tenant's own processor, which should be stated in the DPA.
- Idempotency keys and webhook logs must not contain PII (Stripe explicitly warns for idempotency keys).

### Gaps
- Art. 12(3) one-month response deadline and Art. 20 portability not fetched; not cited here.
- No source gathered on audit-log immutability standards.
