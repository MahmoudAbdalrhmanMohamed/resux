import path from "node:path";
import { defineConfig } from "vitest/config";

const rootDir = import.meta.dirname;

export default defineConfig({
  resolve: {
    alias: [
      // Exact root import only; the subpaths below (and unaliased ones like
      // resuxjs/node, which self-references the package) must not match it.
      { find: /^resuxjs$/, replacement: path.resolve(rootDir, "src/index.ts") },
      { find: "resuxjs/create", replacement: path.resolve(rootDir, "src/create.ts") },
      { find: "resuxjs/halal", replacement: path.resolve(rootDir, "src/halal-core/index.ts") },
      { find: "resuxjs/i18n", replacement: path.resolve(rootDir, "src/i18n/index.ts") },
      { find: "resuxjs/reactivity", replacement: path.resolve(rootDir, "src/reactivity/index.ts") },
      // Exact, so a runtime subpath (resuxjs/runtime/snapshot-csp) resolves through the package exports map the way a
      // consumer resolves it, instead of being rewritten to a path under this file.
      { find: /^resuxjs\/runtime$/, replacement: path.resolve(rootDir, "src/runtime/index.ts") },
      { find: "resuxjs/compiler", replacement: path.resolve(rootDir, "src/compiler/adapter.ts") }
    ]
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    testTimeout: 60000
  }
});
