# Tenancy and authentication

Who the callers are, how each one proves itself, what it may touch, and how a tenant is created. Tenant data isolation (row-level security) is in `data-model.md`. Phase: F2 (identity, signing, tokens, audit), F3 (identity forwarded to skills), F11 (staff audience).

Status tags are defined in `conventions.md`.

## 1. Entities

| Entity              | Fields (domain)                                                                             | Notes                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `Tenant`            | id, name, status, data region (open), retention settings                                    | Isolation boundary. Every other record carries its `tenant_id`.           |
| `SigningCredential` | key id, scopes, mode (`test` or `live`), status, previous-secret grace deadline, revoked-at | The secret itself is never in the domain. An adapter stores it encrypted. |
| `EndUser`           | the tenant's own id for the person (`external_id`), bounded attributes                      | Not a platform account. Exists only as far as the tenant asserts it.      |
| `EndUserToken`      | token id, tenant, `external_id`, expiry, revoked-at                                         | Audience `end_user`.                                                      |
| Staff user (F11)    | tenant, role (Owner, Member, Developer)                                                     | Audience `tenant_staff`.                                                  |

## 2. Audiences

An audience is a set of consumers with the same data-access model. The server derives it from the credential. A caller can never ask for an audience. One token carries exactly one audience. (decided, standard section 4)

| Audience        | Who                   | Credential                            | Sees                                                   | Phase |
| --------------- | --------------------- | ------------------------------------- | ------------------------------------------------------ | ----- |
| `tenant_system` | The tenant's backend  | HMAC-signed request (key id + secret) | Everything of its own tenant, within its scopes        | F2    |
| `end_user`      | The tenant's customer | End-user token                        | Only that user's own conversations, runs and approvals | F2    |
| `tenant_staff`  | Tenant employees      | Staff session (mechanism open)        | Tenant data by role                                    | F11   |

Each audience has its **own route group**, not a filter inside a handler. A mistake in one group's policy must not expose another audience's data. Third-party systems never authenticate as a person's account. (decided)

## 3. Tenant onboarding (step by step)

Before the dashboard exists (F11), the operator onboards tenants with CLI commands. (proposal: the CLI is the only onboarding path until F11)

1. Operator runs the create-tenant command with the tenant name and region (region decision open).
2. The system creates the `Tenant` and writes an audit row naming the operator as executor.
3. The operator issues a signing credential for `test` and one for `live`. Each returns a key id and a secret, shown once. The secret is stored encrypted, never hashed, because verifying a signature needs it.
4. The operator delivers the credentials to the tenant out of band.
5. The tenant registers its LLM credential, skills and bot through the API (see the other files).
6. Offboarding (F9): deletion or return of the tenant's data when the contract ends, per the processor duties; it is an audited command.

## 4. Signing credential

| Property    | Rule                                                                                                                                                                                                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Parts       | A key id (public, safe to log) and a secret (never logged, never returned after creation).                                                                                                                                                                                       |
| Mode        | `test` or `live`. Different credentials with different secrets. A `test` credential can only reach test data and mocked skills.                                                                                                                                                  |
| Scopes      | A closed set defined in `domain` (not free strings). Proposed set: `conversations:read`, `conversations:write`, `runs:read`, `runs:cancel`, `approvals:write`, `skills:manage`, `llm-credentials:manage`, `bots:manage`, `webhooks:manage`, `end-user-tokens:create`. (proposal) |
| Status      | `active`, `revoked`. A revoked credential fails exactly like an unknown one.                                                                                                                                                                                                     |
| Rotation    | Issue the new secret. The previous secret stays valid for a **grace window** so the tenant deploys when ready. Proposed window: 7 days, the same overlap the webhook signing uses. (proposal)                                                                                    |
| Storage     | Envelope-encrypted (see `byok-and-llm.md` section 4 for the scheme). Permission names live in one constants file.                                                                                                                                                                |
| Who rotates | Operator CLI until F11, then the staff dashboard. Rotation is never an HTTP maintenance endpoint. (proposal)                                                                                                                                                                     |

### 4.1 Request authentication (every tenant-system request)

The exact signed parts and header names are fixed in the Phase 2 ADR. (open) The properties below are decided; the specifics marked proposal are a starting point.

1. The request-id hook runs first, on the root instance, so even a routing 404 has an id. It honors a client `X-Request-Id` if sent. (decided)
2. The auth plugin reads the key id, the timestamp and the signature. If any is missing the answer is `UNAUTHENTICATED`.
3. It looks up the credential by key id. Unknown id, revoked credential and bad signature all produce the **same** `INVALID_CREDENTIALS` answer, so accounts cannot be enumerated. (decided)
4. It checks the timestamp is within the tolerance window. (proposal: 5 minutes, never 0)
5. It recomputes the HMAC over the signed parts **for every candidate secret** (current, and previous while in its grace window) and compares in **constant time without stopping at the first match**, so timing does not reveal which one matched. (decided)
6. The signed parts bind the method, the path with query, the timestamp and a hash of the body. (proposal)
7. On success it derives tenant, mode, scopes and audience from the credential.
8. It applies the rate limit. The limit key includes the tenant, so a large tenant cannot consume a small one's quota. (decided)
9. It opens the transaction and sets the tenant context (`SET LOCAL`, see `data-model.md`).
10. The handler runs. If the operation changes access or configuration it writes an audit row in the same transaction.

Failed attempts count against an attempt limit that is **identical to the limit of every other surface of the product**. (decided)

## 5. End-user identity (ADR 0010, decided)

The platform issues the token. The browser never holds a tenant secret.

**Minting, step by step**

1. The end user is signed in to the tenant's own app, which knows who they are.
2. The tenant backend calls the token endpoint, HMAC-signed, with an `Idempotency-Key`. The body carries the tenant's own user id (`external_id`), a bounded set of `attributes`, and optionally a bot alias.
3. We verify the signature (section 4.1) and the `end-user-tokens:create` scope.
4. We create an `EndUserToken` for that tenant and that `external_id` and return it with its expiry. Proposed lifetime: 15 minutes. (proposal)
5. The tenant backend gives the token to its client (widget or browser). The tenant mints a new one when needed.

**Using the token**

1. The client calls an end-user route with the token.
2. We validate it. Wrong, expired and revoked tokens give the **same** `UNAUTHENTICATED` answer, so token state cannot be probed.
3. The audience is `end_user`. Only the end-user route group accepts it.
4. The scope service returns only that user's own conversations. Anything else answers 404, not 403.
5. Rate limits apply per token and per tenant.

**Identity inside skill calls.** When a skill is called, the platform signs the request and includes `end_user: { id, attributes }` in the signed body. A skill that verifies the signature can trust the identity. A client cannot inject it.

**Rules**

- Attributes come only from the signed backend call, never from the end user. The tenant is the authority on its own users.
- Attribute size is capped. Attributes are personal data: retention and erasure apply.
- Revocation is possible at any time.
- Open: token format (opaque and stored hashed, or signed by us), default lifetime, refresh behavior.

## 6. Authorization and data scope

- **One scope service per audience** answers "which records can this caller reach". No handler builds that condition itself. (decided, standard section 5)
- **An id in the URL or body is a filter, never an authorization.** It is checked against the caller's scope before use.
- **Out-of-scope resource: 404**, never 403, so a 403 never confirms that an id exists.
- **Permission names live as constants in one file.** A misspelled permission silently returns false, so strings are never repeated.
- **Adding a permission and gating existing behavior with it are two separate changes.** The new permission accepts the old one as equivalent until it is seeded everywhere.
- **Seeding permissions never reassigns existing role permissions** unless an explicit flag is passed. People adjust roles by hand in production.
- **Detail responses include the actions the caller may run**, for UIs. The server revalidates every action.
- Staff roles (F11): Owner and Member manage keys, Developer can only view them. (default)

## 7. Test and live mode

| Aspect          | Rule                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Credentials     | Separate signing credentials and secrets per mode.                                                                      |
| Skills          | In `test` mode a skill may point to a mock (`adapters-skills` mock mode). Mocks are unreachable with a live credential. |
| Webhook secrets | Separate test and live signing secrets for outbound events.                                                             |
| Data            | Test and live records are kept apart. Mode is stored on the records. (proposal)                                         |
| LLM credential  | The same tenant credential can serve both modes unless the tenant registers separate ones. (proposal)                   |

## 8. Audit events in this area

Every item below writes an append-only row (who, what, when, from where): tenant created, signing credential issued, rotated, revoked; end-user token minted in bulk or revoked; scopes changed; staff role changed (F11). Changes made by migrations or commands also write a row with the executor identified.

## 9. Errors in this area

| Code                  | HTTP | When                                                                              |
| --------------------- | ---- | --------------------------------------------------------------------------------- |
| `UNAUTHENTICATED`     | 401  | Missing or malformed credentials, expired or revoked end-user token.              |
| `INVALID_CREDENTIALS` | 401  | Signature wrong, key id unknown or revoked. One code for all three.               |
| `FORBIDDEN`           | 403  | Authenticated, but the credential lacks the scope. `details.permission` names it. |
| `RESOURCE_NOT_FOUND`  | 404  | The id does not exist, or exists outside the caller's scope.                      |
| `RATE_LIMIT_EXCEEDED` | 429  | Rate or attempt limit reached. Carries `Retry-After`.                             |

## 10. Open items

| Item                                                         | Status             |
| ------------------------------------------------------------ | ------------------ |
| Exact signed parts, header names, window, grace period       | open (Phase 2 ADR) |
| End-user token format, lifetime, refresh                     | open (Phase 2 ADR) |
| Staff authentication mechanism (F11)                         | open               |
| Whether the operator CLI is the only onboarding path pre-F11 | proposal           |
