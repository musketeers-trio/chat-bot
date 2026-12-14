import { defineConfig } from "vitest/config";

// The Strands processor tests boot a PGlite (real PostgreSQL in WebAssembly) and apply every
// migration for each case, which is slow when the whole workspace's tests run in parallel.
export default defineConfig({
  test: {
    name: "@chatbot/worker",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
