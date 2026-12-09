# packages/application/src/use-cases

> **Built in:** F1 and onward

One file per use case, each a thin orchestration over ports.

## What to build

- F1: `HandleMessage` (creates the run and enqueues it), `CancelRun`.
- F2: `CreateTenant`, `IssueApiKey`, `StoreLlmCredential` (live validation), `RotateCredential`.
- F3: `RegisterSkill`, `PublishSkillVersion`, `ApproveToolCall`, `RejectToolCall`.
- F6: `PublishBotVersion`, `MoveAlias`, `RequestHandoff`, `ReturnToBot`.

## Rules

- A use case takes one command object and returns a `Result`.
- Authorization is checked here, with the tenant context from the caller, not in the route.

Package guide: [../../README.md](../../README.md)
