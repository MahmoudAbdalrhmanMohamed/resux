import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();

describe("CLI runtime boundary", () => {
  it("keeps CLI execution in bin.ts instead of cli.ts", async () => {
    const [binSource, cliSource, nodeSource] = await Promise.all([
      readFile(path.join(root, "src", "bin.ts"), "utf8"),
      readFile(path.join(root, "src", "cli.ts"), "utf8"),
      readFile(path.join(root, "src", "node.ts"), "utf8"),
    ]);

    expect(binSource).toContain("runResuxCli(process.argv.slice(2))");
    expect(cliSource).not.toContain("if (isMainModule())");
    // The property is that the production entry does not reach the CLI module, not that it imports one particular
    // path: the entry used to import "./cli.js" for the handler, and the handler now lives in "./server/runtime.js".
    // Asserting the path would have gone green on a move that also put the CLI back in the entry's graph.
    expect(nodeSource).not.toContain('from "./cli.js"');
    expect(nodeSource).toContain('from "./server/runtime.js"');
  });

  it("executes internal CLI checks through dist/bin.js", async () => {
    const [deploySource, packageSource] = await Promise.all([
      readFile(path.join(root, "scripts", "verify-deploy-targets.mjs"), "utf8"),
      readFile(path.join(root, "package.json"), "utf8"),
    ]);
    expect(deploySource).toContain('path.join(rootDir, "dist", "bin.js")');
    expect(packageSource).toContain("node dist/bin.js init");
  });

  it("keeps build-only and native modules runtime-lazy for edge bundlers", async () => {
    // The loader moved with the pipeline it serves, so each file is asked for the modules it actually loads: the
    // compiler and sharp are reached from the runtime entry, vite and its Vue plugin from the dev server in the CLI.
    // What the test holds is unchanged - a module that must not be bundled statically is loaded through the lazy
    // helper, never with a bare `await import` - and neither file may import any of them eagerly.
    const [cliSource, runtimeSource] = await Promise.all([
      readFile(path.join(root, "src", "cli.ts"), "utf8"),
      readFile(path.join(root, "src", "server", "runtime.ts"), "utf8"),
    ]);

    expect(runtimeSource).toContain("async function importRuntimeModule<T>(specifier: string)");
    expect(runtimeSource).toContain('importRuntimeModule<typeof import("../compiler/index.js")>("../compiler/index.js")');
    expect(runtimeSource).toContain('importRuntimeModule<typeof import("sharp")>("sharp")');
    expect(cliSource).toContain('importRuntimeModule<typeof import("vite")>("vite")');
    expect(cliSource).toContain('importRuntimeModule<typeof import("@vitejs/plugin-vue")>("@vitejs/plugin-vue")');

    for (const source of [cliSource, runtimeSource]) {
      expect(source).not.toContain('await import("../compiler/index.js")');
      expect(source).not.toContain('await import("./compiler/index.js")');
      expect(source).not.toContain('await import("vite")');
      expect(source).not.toContain('await import("@vitejs/plugin-vue")');
      expect(source).not.toContain('await import("sharp")');
    }
    // The CLI no longer carries the loader at all: a CLI that could still load the compiler lazily would be one the
    // production entry can reach it through.
    expect(cliSource).not.toContain("async function importRuntimeModule<T>");
  });
});
