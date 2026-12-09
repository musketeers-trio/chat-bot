# packages/ports/src/platform

> **Built in:** F1

Ambient things the domain must not touch directly.

## What to build

- `Clock` (`now()`), `IdGenerator` (`next()`), `Random` if ever needed.

## Rules

- Fake implementations ship in `../testing` so tests are fully deterministic.

Package guide: [../../README.md](../../README.md)
