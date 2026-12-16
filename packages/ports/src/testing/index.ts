// Fakes and contract-test suites shared by every adapter. Importing this pulls in vitest, so
// production code never imports it (pnpm deps:check forbids it).
export * from "./builders";
export * from "./client-event-log.contract";
export * from "./clock-and-ids";
export * from "./event-bus.contract";
export * from "./fake-skill-executor";
export * from "./in-memory-client-event-log";
export * from "./in-memory-event-bus";
export * from "./in-memory-persistence";
export * from "./in-memory-provider-catalog";
export * from "./in-memory-skill-registry";
export * from "./in-memory-mcp-server-registry";
export * from "./mcp-server-registry.contract";
export * from "./provider-catalog.contract";
export * from "./in-memory-run-configuration";
export * from "./in-memory-run-queue";
export * from "./llm-provider.contract";
export * from "./persistence.contract";
export * from "./recording-observability";
export * from "./run-queue.contract";
export * from "./skill-registry.contract";
export * from "./console-store.contract";
export * from "./in-memory-console-store";
