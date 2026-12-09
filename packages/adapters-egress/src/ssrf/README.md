# packages/adapters-egress/src/ssrf

> **Built in:** F3

The SSRF-safe outbound HTTP client.

## What to build

- HTTPS only. Resolve A and AAAA, validate every address, then connect to the validated IP while keeping Host and SNI.
- Redirects disabled. Block the OWASP list (loopback, private, link-local, `169.254.169.254`, IPv4-mapped IPv6) after canonicalization.
- Same policy on every retry. Egress proxy in a private subnet in production.

## Rules

- A hostname allow-check is NOT enough: it does not stop DNS rebinding.
- Used by skills, MCP discovery, outbound webhooks and custom LLM base URLs.

## Done when

- Tests: `169.254.169.254`, private ranges, a rebinding domain and a redirect to an internal host are all refused.

Package guide: [../../README.md](../../README.md)
