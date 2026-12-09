# Engineering practices

These apply to any language or framework. If the project already has a convention, it wins; otherwise use this.

## Design and patterns

- **Respect the existing architecture.** Before creating anything, identify how the project is organized (layers, modules, naming) and fit into it. *Why: a second way of doing the same thing doubles the maintenance cost.*
- **Separate responsibilities.** Business logic does not depend on the UI, the database or the framework; those dependencies enter at the edges. *Why: each part can be tested and changed on its own.*
- **Use a pattern only if it solves a present problem.** Name the pattern in the code or the commit when you apply it. Do not build abstractions, layers or configuration "just in case". *Why: speculative complexity costs today and is rarely used.*
- **Prefer composition over inheritance** and explicit dependencies over global state. *Why: behavior is easier to follow and to test.*

## No redundancy

- **Search before you write.** Check whether a function, component or constant that does the same thing already exists, and reuse it. *Why: duplicated code diverges and breeds bugs.*
- **One source of truth** for each business rule, constant, schema and configuration value.
- **Extract on the third repetition,** not before, and only if the repeated code changes for the same reason. Two similar pieces that evolve differently stay separate. *Why: a premature abstraction couples unrelated things.*
- **No dead code, commented-out code or magic values:** delete them or give them a name.
- **New dependencies:** before adding one, confirm the standard library or what is already installed does not solve it.

## Code quality

- Names that express intent; short functions with a single responsibility.
- Comments explain why, not what.
- Explicit errors: never swallow them silently; fail early with a message that allows diagnosis.
- Follow the style of the surrounding code (naming, comment density, language). *Why: consistency lowers the reading load.*

## Data, resilience and performance

- **Migrations** backward compatible and reversible when possible. Do not alter existing data without confirmation.
- **Idempotency and transactions:** an operation that can be repeated (retry, double click) must not duplicate effects; changes that must happen together go in one transaction.
- **External calls** with a timeout; retry only idempotent operations, with growing backoff.
- **Measure before optimizing.** Avoid N+1 queries and listings without pagination or a limit.
- **Structured logs** with enough context to diagnose and no sensitive data.
- **Public contracts** (APIs, formats) change in a compatible way; a breaking change is versioned and announced.
