# 0002. Monorepo, TypeScript and hexagonal boundaries

- **Status:** Proposed
- **Date:** 2026-12-09

## Context

The product is a multi-tenant, API-first chatbot platform. Custom-software companies (tenants) register skills and use their own LLM keys. The user chose TypeScript over Rust after a trade-off discussion: the agent loop spends more than 95% of its time waiting for the LLM, so language speed is not the constraint, and the TypeScript ecosystem gets agent SDKs and MCP support first.

The LLM and agent SDK landscape moves fast. The Vercel AI SDK renamed APIs between major versions (`stepCountIs` to `isStepCount`, `onStepFinish` to `onStepEnd`). `@openai/agents` is still pre-1.0.

## Decision

1. **pnpm workspace** with `apps/*` and `packages/*`. Packages are internal ("just-in-time"): `exports` points at `src/index.ts`, there is no build step in development. A build step (bundling the apps) is introduced in Phase 9 with deployment.
2. **Layers and allowed imports**

   ```
   domain  <-  ports  <-  application  <-  apps
   domain, ports  <-  adapters-*  <-  apps
   contracts  <-  sdk, apps
   ```

   `domain` imports nothing. `application` imports only `domain` and `ports`. Adapters never import each other or `application`; they share behavior through a port wired in the app's composition root. Enforced by `dependency-cruiser` (`pnpm deps:check`) and proven in CI.

3. **Purity enforced by tooling, not goodwill.** `domain`, `ports`, `application` and `contracts` compile with `types: []`, so Node globals do not exist there. ESLint forbids `Date.now()`, `new Date()` and `Math.random()` in `domain` and `application`; time and ids come through the `Clock` and `IdGenerator` ports.
4. **SDKs stay behind ports.** The AI SDK (`ai`) is an implementation detail of `adapters-llm`, never imported by `domain` or `application`. `@openai/agents` is not used in the core.
5. **Exact version pins** for every dependency. Tooling at creation (checked on npm 2026-12-09): TypeScript 6.0.3, Vitest 5.1.2, ESLint 10.16.0, typescript-eslint 8.75.0, Prettier 3.10.2, dependency-cruiser 18.9.1, Node 22 LTS, pnpm 12.28.0.

## Consequences

- **TypeScript stays on 6.0.x.** TypeScript 7.0.2 exists, but typescript-eslint 8.75.0 declares `typescript >=4.8.4 <6.1.0`. Revisit when typescript-eslint widens its range. Dependabot ignores the major bump until then.
- `@types/node` stays on 22 to match the Node 22 runtime.
- Cross-package refactors are cheap. The price is that the boundary rules must be kept honest: a new package needs a rule.

## Open

- Whether `packages/sdk` is published to npm under a public name. It needs a real build when published.
