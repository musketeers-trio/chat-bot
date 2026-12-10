# BYOK and LLM access

How the tenant's own LLM keys are registered, protected and used, how models are called through one port, and how tokens and cost are accounted. Phase: F1 (fake provider), F2 (credentials, real providers, capabilities, cost), F3 (schema normalizer), F8 (embeddings, if in scope).

Status tags are defined in `conventions.md`.

## 1. The rule

Every tenant uses its **own** provider keys. The platform never uses its own provider keys for a tenant's traffic, not even as a fallback when the tenant's key fails. (decided, ADR 0008)

Consequence: all runs, retries, evals and guardrails that spend tokens spend the tenant's money. Cost per turn, quotas and abuse limits are MVP concerns, not billing details.

## 2. LLM credential model

| Field           | Meaning                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------- |
| provider        | `anthropic`, `openai` first. Others later through the same port.                                              |
| alias           | Human name. Several credentials per provider are allowed, picked by alias. (default)                          |
| default flag    | Which one is used when a bot does not name an alias.                                                          |
| last four       | The only part of the key ever displayed.                                                                      |
| status          | `active`, `invalid`, `expired`, `rate_limited`. Shown to the tenant with last-used-at. (default)              |
| validated at    | When the live check last succeeded.                                                                           |
| ciphertext blob | Ciphertext, iv, tag, wrapped data key, kek id, version. Never in the domain, only in the persistence adapter. |

## 3. Registering a credential (step by step)

1. The tenant system calls the credentials endpoint with provider, alias and the key. The call is signed and needs the `llm-credentials:manage` scope. It carries an `Idempotency-Key`.
2. Input is validated at the edge: provider is supported, alias is unique for the tenant, key is a non-empty string of sane length.
3. **Live validation:** the worker-side adapter makes a minimal, cheap call to the provider with that key. (default)
4. If validation fails, nothing is stored. The answer is `LLM_KEY_INVALID` with sanitized provider detail. The tenant's previous key stays in place.
5. If it succeeds: generate a fresh data key, encrypt the key with it (section 4), wrap the data key with the KMS key, store the blob.
6. Write an audit row (credential added, by whom, from where). Never write the key.
7. Respond with the masked credential: provider, alias, last four, status `active`.

## 4. Encryption (default, ADR 0008 is still Proposed)

| Item       | Rule                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------ |
| Algorithm  | AES-256-GCM, a **fresh data key per credential**, random 96-bit nonce.                                 |
| AAD        | `tenant_id` + `credential_id`. A ciphertext moved to another tenant or credential fails to decrypt.    |
| Master key | Wraps the data keys, lives in a KMS (provider depends on data residency, open). Never in the database. |
| Dev key    | A local key from an environment variable, refused when `NODE_ENV=production`.                          |
| Decryption | Only inside the worker, only for the call that needs it. The API process never decrypts LLM keys.      |
| Cache      | Unwrapped data keys are cached in worker memory with a short TTL to respect KMS per-second quotas.     |
| Rotation   | Master-key rotation re-wraps data keys. It does not re-encrypt payloads.                               |
| Never      | Never logged, put in a prompt, trace attribute, error message or response. Redaction is tested.        |

The same scheme protects signing secrets (`tenancy-and-auth.md`) and, in F7, MCP OAuth tokens.

## 5. Replacing or rotating a credential

1. The new key is validated live first (section 3, step 3).
2. If validation fails, the old key stays active. Nothing changes.
3. If it succeeds, the new blob is stored and the new key becomes the one used for new calls.
4. The old key is kept usable for a few minutes because in-flight runs still use it. (default: Vercel recommends keeping it briefly; proposal: 5 minutes)
5. An audit row records the replacement.
6. Rotating a key never interrupts a run in progress.

## 6. Using a credential at run time (worker)

1. The pinned bot version names a provider and optionally an alias. If no alias, the tenant's default credential for that provider is used.
2. If no usable credential exists, the run fails with `LLM_KEY_MISSING` (the tenant must act). There is no fallback. (decided)
3. The worker loads the blob, unwraps the data key (using the cache if fresh), decrypts into memory.
4. The key is passed **per call** to the `LlmProvider` port. A provider adapter is never constructed with a global key.
5. After the call the plaintext is dropped.
6. Last-used-at is updated. Status changes by the outcome (next section).

## 7. Provider outcomes and the codes they produce

| Provider outcome                         | Domain error          | Status change on credential           | Code on the run / API              | Who fixes it |
| ---------------------------------------- | --------------------- | ------------------------------------- | ---------------------------------- | ------------ |
| 401/403 authentication failure           | `TenantKeyInvalid`    | `invalid`                             | `LLM_KEY_INVALID`                  | Tenant       |
| Credit exhausted, quota or billing limit | `TenantQuotaExceeded` | `rate_limited` or kept                | `LLM_QUOTA_EXCEEDED`               | Tenant       |
| Rate limit (429) that clears             | `TenantQuotaExceeded` | `rate_limited`, then back to `active` | `LLM_QUOTA_EXCEEDED` after retries | Tenant       |
| Timeouts, 5xx, connection errors         | `ProviderUnavailable` | none                                  | `LLM_PROVIDER_UNAVAILABLE`         | Provider     |
| Our own bug or infrastructure failure    | `PlatformError`       | none                                  | `INTERNAL_ERROR`                   | Us           |

Retries for `ProviderUnavailable` are bounded with growing backoff. (proposal: 2 retries) The code distinguishes causes the tenant resolves differently, per the API standard. Provider messages are sanitized before they reach `details`.

## 8. One port, several providers

The core only knows `LlmProvider`:

- Input: the item log mapped to a provider-neutral request, the tool definitions, the model and parameters, and the credential for this call.
- Output: an async stream of canonical events: text delta, tool-call delta, tool-call ready, usage, finish, error.
- Capabilities (section 9) are queryable.

Provider SDKs, including the Vercel AI SDK (pinned `ai` 7.1.4 at design time), are an implementation detail behind this port. They are never imported by `domain` or `application`.

## 9. Model capability matrix (F2)

Every model has flags: forced tool choice, strict schemas, parallel tool calls, deferred tool loading, Responses-API-only, context window. Lookup is by provider and model id with a conservative default for unknown models.

When a bot is configured, any combination the model cannot run is **rejected at configuration time**, not at run time. Example: forcing a tool returns 400 on Claude Opus 5.5 and Sonnet 5.5, so that setting is refused for those models. (default)

## 10. Provider mapping rules (F2, F3)

| Topic            | Rule                                                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| State            | Our item log is the only conversation state. Never use provider-held state (`previous_response_id`, provider conversations).                        |
| OpenAI tools     | `function_call` and `function_call_output` joined by `call_id`. Reasoning items must be sent back with tool results.                                |
| Anthropic tools  | `tool_use` and `tool_result` blocks. The `tool_result` comes first in the next user message and right after the `tool_use`, or the API answers 400. |
| Strict schemas   | The strictest dialect wins: `additionalProperties: false`, every property in `required`, optional ones as a union with `null`.                      |
| Tool names       | Sanitize to `^[a-zA-Z0-9_-]{1,128}$` (MCP allows `.`), keep a reverse map, reject collisions.                                                       |
| Reasoning items  | Stored opaquely in the item log and replayed to the same provider that produced them.                                                               |
| Custom base URLs | OpenAI-compatible endpoints are allowed only through the egress client. (open, decision 7; recommendation: yes)                                     |
| Tool count       | Warn when a bot passes about 20 tools in a turn (OpenAI soft limit). Tool order is kept stable to protect prompt caching. (default)                 |

## 11. Tokens and cost accounting (F2)

1. Every provider call reports usage: input, cache read, output and reasoning tokens.
2. The cost is tokens times a **versioned price table**. Each usage record stores `pricing.version`, so an old turn keeps the prices it was computed with. (default)
3. A usage record is stored per turn, per tenant, per bot version, per model.
4. Cost is a reporting figure for the tenant's own spend. The tenant pays its provider directly. Platform billing is separate (F11).
5. Tokens by type and cost are also exposed as metrics and as trace attributes (the spec has no cost or tenant fields, so we add them). See `observability-and-operations.md`.
6. Quotas and caps by tokens or cost per tenant are F9.

## 12. Open items

| Item                                                       | Status                                                                                                                                 |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI-compatible custom base URLs (decision 7)            | open (recommendation: yes, via egress only)                                                                                            |
| Who pays eval judge and simulated-user calls (decision 2)  | open (recommendation: tenant suites use tenant key with a cost warning; platform regression uses fake LLM and an internal CI-only key) |
| Embeddings under BYOK, and re-embedding on provider change | open (F8)                                                                                                                              |
| Data residency, which decides the KMS                      | open                                                                                                                                   |
| Retry count for provider unavailability                    | proposal                                                                                                                               |
| Grace period for a replaced key                            | proposal                                                                                                                               |
