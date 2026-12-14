/**
 * Architecture rules (hexagonal boundaries). Run with `pnpm deps:check`.
 * Rationale: docs/adr/0002-monorepo-and-hexagonal-boundaries.md
 *
 * Direction of dependencies:
 *   domain  <-  ports  <-  application  <-  apps
 *   domain, ports  <-  adapters-*  <-  apps      (adapters never import each other or application)
 *   contracts  <-  sdk, apps                     (contracts import nothing internal)
 */

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies make modules impossible to reason about in isolation.",
      from: {},
      to: { circular: true },
    },
    {
      name: "domain-is-pure",
      severity: "error",
      comment:
        "domain imports nothing: no other package, no npm module, no Node core module. Pure model only.",
      from: { path: "^packages/domain/src", pathNot: "\\.test\\.ts$" },
      to: { pathNot: "^packages/domain/src" },
    },
    {
      name: "ports-only-domain",
      severity: "error",
      comment: "ports are interfaces over domain types. No implementations, no libraries.",
      from: {
        path: "^packages/ports/src",
        pathNot: ["\\.test\\.ts$", "^packages/ports/src/testing"],
      },
      to: { pathNot: "^packages/(ports|domain)/src" },
    },
    {
      name: "application-only-domain-and-ports",
      severity: "error",
      comment:
        "Use cases depend on domain and ports only. Never on adapters, frameworks or npm packages.",
      from: { path: "^packages/application/src", pathNot: "\\.(test|testkit)\\.ts$" },
      to: { pathNot: "^packages/(application|domain|ports)/src" },
    },
    {
      name: "contracts-isolated",
      severity: "error",
      comment: "Public API contracts are decoupled from the domain model. They may use zod only.",
      from: { path: "^packages/contracts/src", pathNot: "\\.test\\.ts$" },
      to: { pathNot: "^(packages/contracts/src|node_modules/zod/)" },
    },
    {
      name: "adapters-not-to-application",
      severity: "error",
      comment:
        "Adapters implement ports. They do not know about use cases, apps, evals or the SDK.",
      from: { path: "^packages/adapters-[^/]+/src" },
      to: { path: "^(packages/(application|evals|sdk)|apps)/" },
    },
    {
      name: "adapters-not-to-adapters",
      severity: "error",
      comment:
        "Adapters never import each other. Share behavior through a port and wire it in the app composition root.",
      from: { path: "^packages/(adapters-[^/]+)/src" },
      to: { path: "^packages/adapters-", pathNot: "^packages/$1/src" },
    },
    {
      name: "strands-sdk-isolated",
      severity: "error",
      comment:
        "The Strands Agents SDK is an implementation detail of adapters-strands, as the model SDKs are of adapters-llm. Nothing else imports it.",
      from: { path: "^(packages|apps)/", pathNot: "^packages/adapters-strands/" },
      to: { path: "(^|/)@strands-agents/" },
    },
    {
      name: "sdk-isolated",
      severity: "error",
      comment:
        "The SDK ships to tenants. It may depend on contracts only, never on platform internals.",
      from: { path: "^packages/sdk/src", pathNot: "\\.test\\.ts$" },
      to: { path: "^(packages/(?!sdk|contracts)|apps/)" },
    },
    {
      name: "packages-not-to-apps",
      severity: "error",
      comment: "Apps are the outermost layer. Nothing imports them.",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "apps-not-to-apps",
      severity: "error",
      comment:
        "api and worker talk through the queue and the event bus, never by importing each other.",
      from: { path: "^apps/([^/]+)/" },
      to: { path: "^apps/", pathNot: "^apps/$1/" },
    },
    {
      name: "no-test-code-in-production",
      severity: "error",
      comment: "Production code must not import test files.",
      from: { path: "^(packages|apps)/[^/]+/src", pathNot: "(\\.test\\.ts$|/testing/)" },
      to: { path: "\\.test\\.ts$" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "node", "default", "types"],
    },
    exclude: { path: "(^|/)node_modules/" },
  },
};
