# apps/api/src/composition

> **Built in:** F2

The composition root: the only place that wires adapters to ports.

## What to build

- Parse configuration, build every adapter, build use cases, return a container.
- Fail fast on invalid configuration, in production refuse the local KEK.

## Rules

- This is the only code allowed to import `application` and `adapters-*` together.

Package guide: [../../README.md](../../README.md)
