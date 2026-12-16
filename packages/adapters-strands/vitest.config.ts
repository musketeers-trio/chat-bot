import { defineConfig } from "vitest/config";

// Most tests here boot their own PGlite (real PostgreSQL in WebAssembly), which is heavy. Running
// the files one after the other keeps this package from starving the rest of the workspace's
// tests when the whole suite runs in parallel.
export default defineConfig({
  test: {
    name: "@chatbot/adapters-strands",
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
