# packages/adapters-egress/src/webhook-delivery

> **Built in:** F5

Outbound event webhooks to tenants.

## What to build

- Retry schedule: immediate, 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 14 h, 20 h, 24 h, with jitter.
- 410 disables the endpoint. 429, 502, 504 throttle and honor `Retry-After`. Timeout 15-30 s.
- Manual resend. Separate test and live signing secrets.

## Rules

- Different rules from skill calls: skill calls happen inside a chat turn (short timeout, one retry), event webhooks are asynchronous.

Package guide: [../../README.md](../../README.md)
