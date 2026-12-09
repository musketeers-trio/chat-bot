import { readdirSync } from "node:fs";

import { defineConfig } from "vitest/config";

// One Vitest project per workspace package, named after its package.json "name".
// Folders are listed explicitly because a "packages/*" glob also matches README.md files.
const projects = ["packages", "apps"].flatMap((group) =>
  readdirSync(group, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `${group}/${entry.name}`),
);

export default defineConfig({
  test: { projects },
});
