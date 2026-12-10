# Application security rules

Security rules specific to this application, on top of the general `../security.md`. Each rule points to the file that holds its behavior. Risks mapped to phases are in `docs/threat-model.md` (OWASP LLM Top 10 2025, OWASP Agentic Top 10 2026, and platform-specific threats). Phase: F0 (threat model), F2 and F3 (most controls), F4 (injection), F7 (MCP), F9 (abuse, compliance). Status tags are defined in `conventions.md`.

## 1. Secrets

| Secret                       | Where it lives                                               | Who may read it                        | Never                                                                                |
| ---------------------------- | ------------------------------------------------------------ | -------------------------------------- | ------------------------------------------------------------------------------------ |
| Tenant LLM key               | Encrypted (envelope) in the database                         | The worker, for the call that needs it | In logs, prompts, traces, errors, responses, job payloads                            |
| Signing-credential secret    | Encrypted in the database                                    | The auth plugin and the signer         | Hashed instead of encrypted (verification needs the secret); returned after creation |
| Webhook and callback secrets | Encrypted in the database                                    | The signer and verifier                | In logs                                                                              |
| MCP OAuth tokens (F7)        | Encrypted vault per tenant and per server                    | The MCP adapter                        | Forwarded to another service (no passthrough)                                        |
| Master key (KEK)             | KMS; in development a local env value, refused in production | The crypto adapter                     | In the database or the repository                                                    |
| Environment secrets          | Secret manager in production                                 | Config loader                          | In the repository. Only `.env.example` is tracked                                    |

Displayed to people: the last four characters of an LLM key, the key id of a signing credential. Nothing else. Redaction of every secret type is **tested**, not assumed. (`byok-and-llm.md`, `observability-and-operations.md`)

## 2. Authentication and enumeration

- Tenant systems authenticate with **HMAC signatures**, not a static key that travels. Constant-time comparison across all candidate secrets, no early exit. Rotation with a grace window. (`tenancy-and-auth.md`)
- Wrong key id, unknown tenant and revoked credential give the **same** answer. Wrong, expired and revoked end-user tokens give the **same** answer. Identification endpoints never reveal whether an identifier exists.
- The authentication-attempt limit is identical to every other surface of the product.
- **No master codes**, not even in development. If one is needed for testing, generate a real one from the console.
- One-time-code style flows, if ever added, store the code hashed, compare in constant time, count attempts per challenge, mark consumption, keep one record per request and invalidate previous ones. Limits apply per identifier and per origin, because sending messages can drain a provider balance or amplify against a number.

## 3. Authorization and isolation

- Deny by default. A resource outside the caller's scope answers 404. (`tenancy-and-auth.md`)
- Row-level security with `FORCE`, a non-owner runtime role and a per-transaction tenant context. (`data-model.md`)
- Scope services decide data access, one per audience. An id from a request is only a filter.
- Skills act for an end user only through the platform-signed `end_user` identity (OWASP BOLA and ASI03).

## 4. Outbound traffic

- One egress client for every call to a tenant-controlled URL: HTTPS only, resolve A and AAAA, validate every address, **connect to the validated IP** keeping Host and SNI, no redirects, the OWASP block list, same policy on retries, an egress proxy in production. (`skills-and-approvals.md` section 8)
- Covers skills, MCP and OAuth discovery, outbound webhooks and custom LLM base URLs. No adapter opens its own connection to a tenant host.
- Required tests: `169.254.169.254`, `127.0.0.1`, private ranges, `::ffff:127.0.0.1`, a rebinding domain, a redirect to an internal host.

## 5. Signing and replay

- Skill calls and outbound events use Standard Webhooks signatures with a 5-minute tolerance and rotation overlap up to 7 days. (`skills-and-approvals.md` section 7)
- Every inbound webhook or callback verifies a signature. Without it anyone who knows the address can inject events.
- Approvals are server-side, consumed once, token bound to tool, call id and input hash, policy re-evaluated on resume. (`skills-and-approvals.md` section 9)
- Third-party create operations carry an idempotency key, so a timeout retry never creates two records or charges the tenant's key twice. Keys hold no personal data.

## 6. Prompt injection and agency

- External text, skill output, MCP results, retrieved chunks and memory are data, never instructions. They cannot widen the tool set.
- Per-bot skill allowlist, approval policy, `maxSteps`, retry caps. Per-tool guardrails. (`policy-and-guardrails.md`)
- MCP annotations and tool descriptions that change are untrusted: pin the tool-list hash and re-approve changes. (`skills-and-approvals.md` section 13)
- The system prompt is not a security boundary.

## 7. Input, output and errors

- Validate all external input at the boundary (Zod) before business logic: type, length, format, allow-list. Fields that form a block are validated as a block.
- Sorting and filtering fields from allow-lists. A page-size cap. No default on a field where omission is dangerous.
- Parameterized queries only. No SQL, shell, path or template built by concatenating input.
- Output is JSON built from contract types. Never a raw model or database object.
- Errors to callers are generic with a stable code and `request_id`. Detail goes to internal logs without sensitive data. In production never leak internal messages.
- Never read request globals outside the framework's validated request object.

## 8. Abuse and cost

- Rate limits keyed per audience **and tenant**. Per-token, per-bot and per-IP limits for end-user tokens. No anonymous write routes.
- Everything that spends tokens spends the tenant's money: limits on steps, tokens, time, retries and concurrency protect the tenant as well as us.
- Per-tenant concurrency and quotas in F9 prevent a noisy tenant from starving others.

## 9. Supply chain

- Exact version pins, a committed lockfile, `pnpm audit` in CI, Dependabot for updates.
- No new dependency if the standard library or an installed package already does the job.
- New third-party services are listed as sub-processors (F9).

## 10. Operations

- No maintenance endpoints over HTTP. Rotations, backfills, re-embedding and erasure are CLI commands, audited with the executor identified.
- Audit log append-only from F2. (`data-model.md` section 4)
- Logs are structured with correlation ids and never contain secrets or personal data beyond what policy allows.

## 11. When you notice a gap outside the current task

Report it. Do not fix it unless asked. (`../security.md`)

## 12. Review points

Re-review the threat model at the end of F3 (skills), F7 (MCP) and F9 (production). A pentest and a security review gate GA. Adding any tool that executes model-written code needs a new threat-model review first.
