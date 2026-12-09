# packages/sdk/src/skills

> **Built in:** F5

Helpers for tenants to define and serve skills.

## What to build

- `defineSkill({ name, description, input: zodSchema, handler })`.
- A request handler on web-standard `Request` and `Response` that verifies the signature, validates input and answers in the contract shape. Thin adapters for Express and Fastify.

## Rules

- The description is what the model reads. Docs must teach how to write good ones (3-4 sentences, when to use, when not to).

Package guide: [../../README.md](../../README.md)
