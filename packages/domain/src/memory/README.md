# packages/domain/src/memory

> **Built in:** F6

Memory scopes and their lifetimes.

## What to build

- Scopes: `request` (one turn), `conversation`, `user` (key: tenant + verified end user), `bot`, `config/secret`, `skill-local` (reset when the skill ends).
- Provenance on every write: who wrote it, from which run.

## Rules

- `config/secret` is never visible to the model.
- Cross-session memory is a poisoning surface (OWASP ASI06). Only explicit actions write it.

Package guide: [../../README.md](../../README.md)
