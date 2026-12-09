# packages/domain/src/skill

> **Built in:** F3

What a tenant exposes to the bot.

## What to build

- `Skill` and immutable `SkillVersion`: name, description, input JSON Schema, optional output schema, approval policy, URL per environment, idempotent flag.
- Tool-name sanitizer. Name exposed to the model is `skillSlug__toolName`, validated against `^[a-zA-Z0-9_-]{1,128}$`, with a reverse map and collision rejection.
- Schema validation rules: strict subset (`additionalProperties: false`, every property required, optionals as union with `null`).
- Description lint: warn when a description is shorter than about 3 sentences.

## Rules

- Skill versions are immutable. Editing creates a new version.
- A bot allowlists skills. A skill is never globally visible to every bot.

Package guide: [../../README.md](../../README.md)
