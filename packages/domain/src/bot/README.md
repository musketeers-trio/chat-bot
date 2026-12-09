# packages/domain/src/bot

> **Built in:** F6

Bots, immutable versions and aliases.

## What to build

- `Bot` with a mutable `draft` and immutable `BotVersion` snapshots: prompt, model and parameters, skills with pinned versions, tenant policy, knowledge-index reference.
- `Alias` (`prod`, `staging`, `test`) pointing at a version, with optional traffic split. Rollback is repointing an alias.
- Stable variant assignment per conversation or end user.

## Rules

- Open conversations stay on the version they started with.
- The snapshot must contain EVERYTHING that changes behavior, including the knowledge index. Forgetting one is the known Copilot Studio blind spot.

Package guide: [../../README.md](../../README.md)
