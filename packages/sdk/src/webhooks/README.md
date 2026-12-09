# packages/sdk/src/webhooks

> **Built in:** F5

Signature verification for tenants.

## What to build

- `verifyWebhook(headers, body, secret)` with a 5-minute tolerance.
- Support for two secrets during rotation.

## Rules

- Evaluate the official `standardwebhooks` package before writing our own.

Package guide: [../../README.md](../../README.md)
