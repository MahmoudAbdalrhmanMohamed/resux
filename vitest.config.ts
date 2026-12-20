import path from "node:path";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";

const rootDir = import.meta.dirname;

export default defineConfig({
  // A test that renders a built app imports the modules the build wrote, and a Vue island's server module imports the
  // island's own .vue file. Without this plugin in the test pipeline that import fails here with "Install
  // @vitejs/plugin-vue to handle .vue files", which is a limit of the test process, not of the build.
  plugins: [vue()],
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
    testTimeout: 60000,
    // A hook that builds a fixture app is doing the same work a test does, and several of them build more than one: the
    // media and fonts fixtures start a throwaway app each. Without this they got Vitest's 10 s default while the tests
    // they set up got 60 s, which is how a two-core Windows runner timed out in a beforeAll that builds three apps and
    // passed on Linux in 3.5 s. Matched to testTimeout rather than raised further: a hook that hangs still reports
    // within a minute, and a fixture that genuinely needs longer says so at the hook.
    hookTimeout: 60000
  }
});
