# @chatbot/adapters-egress

Everything that leaves the platform toward a tenant-controlled URL: the SSRF-safe HTTP client, request signing, and outbound event-webhook delivery.

|                 |                                                                                       |
| --------------- | ------------------------------------------------------------------------------------- |
| **Layer**       | Adapter (security-critical)                                                           |
| **Built in**    | F3 (ssrf, signing), F5 (webhook-delivery)                                             |
| **May import**  | `@chatbot/domain`, `@chatbot/ports`, Node `net`, `dns`, `crypto`, `undici` or similar |
| **Imported by** | `apps/*` (wired into `adapters-skills` and others as ports)                           |

## Structure

```
src/
  ssrf/              the only outbound HTTP client            (F3)
  signing/           Standard Webhooks signer                 (F3)
  webhook-delivery/  outbound event webhooks with retries     (F5)
```

## How to implement

### `ssrf` (F3)

- HTTPS only.
- Resolve A and AAAA, validate **every** address, then connect to the validated IP while keeping Host and SNI. A hostname check alone does not stop DNS rebinding.
- Redirects off. A 3xx is a failure.
- Block loopback, private ranges, link-local, `169.254.169.254` and IPv4-mapped IPv6 after canonicalization (OWASP SSRF cheat sheet list).
- Apply the same policy on retries.
- In production route through an egress proxy in a private subnet.

### `signing` (F3)

- Standard Webhooks: HMAC-SHA256, base64, over `msg_id.timestamp.payload`; headers `webhook-id`, `webhook-timestamp`, `webhook-signature`; `whsec_` secrets of 24-64 bytes.
- `webhook-id` is stable across retries (tenants can deduplicate on it).
- Rotation: sign with current and previous secret for up to 7 days.
- Receivers use a 5-minute tolerance, never 0. Ed25519 (`v2a`) is an optional later scheme (decision 6).

### `webhook-delivery` (F5)

- Retry schedule: immediate, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h, with jitter.
- 410 disables the endpoint; 429, 502, 504 throttle and honor `Retry-After`; timeout 15-30 s.
- Thin payloads under 20 KB; manual resend; separate test and live secrets.
- This is asynchronous delivery. Do not reuse skill-call timeouts and retry rules.

## Rules

- This package is the choke point. Every outbound call to a tenant host goes through it: skills, MCP and OAuth discovery, event webhooks, custom LLM base URLs.
- Use `node:crypto` only; no custom crypto.

## Testing

Mandatory cases: `169.254.169.254`, `127.0.0.1`, `10.x`, `::ffff:127.0.0.1`, a domain that resolves to a public IP then rebinds to a private one, and a redirect to an internal host. All must be refused. Add signature tests with known vectors and a replay older than 5 minutes.

## Done when (F3)

- All SSRF cases above are blocked and covered by tests.
- A signature older than 5 minutes is rejected by the verification helper.
