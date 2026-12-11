import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/**
 * The icons entry as a bundler sees it. A client build resolves `resuxjs/icons` through the exports map, and the only
 * thing that keeps the icon loaders (which read the filesystem and load modules at runtime) out of that build is the
 * browser condition. So the assertion is on the shipped package: the condition has to exist, it has to point at a file
 * that exists, and nothing reachable from it may import a node builtin.
 *
 * The graph is walked rather than grepped, so a module that picks a builtin back up two hops in still fails the test.
 */
const packageDir = path.dirname(fileURLToPath(import.meta.resolve("resuxjs/package.json")));

const NODE_BUILTINS = ["node:fs", "node:fs/promises", "node:path", "node:module", "node:async_hooks"];

/** Specifiers a file imports: `from "x"`, a bare `import "x"`, and `import("x")`. Comments are stripped first. */
function importSpecifiers(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const found = new Set<string>();
  for (const match of withoutComments.matchAll(/\bfrom\s*["']([^"']+)["']/g)) found.add(match[1]!);
  for (const match of withoutComments.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) found.add(match[1]!);
  for (const match of withoutComments.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) found.add(match[1]!);
  return [...found];
}

/** Everything reachable from one entry file: the files visited, and the bare specifiers that are not node builtins. */
async function walk(entry: string): Promise<{ files: string[]; nodeBuiltins: string[]; bare: string[] }> {
  const files: string[] = [];
  const nodeBuiltins = new Set<string>();
  const bare = new Set<string>();
  const seen = new Set<string>();
  const queue = [path.resolve(entry)];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    files.push(file);
    const source = await readFile(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith("node:") || NODE_BUILTINS.includes(specifier)) {
        nodeBuiltins.add(specifier);
        continue;
      }
      if (specifier.startsWith(".")) {
        queue.push(path.resolve(path.dirname(file), specifier));
        continue;
      }
      bare.add(specifier);
    }
  }
  return { files, nodeBuiltins: [...nodeBuiltins].sort(), bare: [...bare].sort() };
}

async function iconsExports(): Promise<Record<string, unknown>> {
  const manifest = JSON.parse(await readFile(path.join(packageDir, "package.json"), "utf8")) as {
    exports?: Record<string, unknown>;
  };
  const entry = manifest.exports?.["./icons"];
  expect(entry, 'the package has no "./icons" export').toBeTruthy();
  if (typeof entry === "string") {
    throw new Error('"./icons" is a bare string export, so it has no browser condition and a client build resolves it to the node entry.');
  }
  return entry as Record<string, unknown>;
}

it("resolves ./icons for a browser build through a browser condition that points at a real file", async () => {
  const entry = await iconsExports();
  const browserTarget = entry.browser;
  expect(browserTarget, 'the "./icons" export has no "browser" condition, so a client build gets the node entry').toBeTypeOf("string");
  const browserFile = path.resolve(packageDir, String(browserTarget));
  await expect(stat(browserFile)).resolves.toBeTruthy();
  expect(entry.import ?? entry.default, "the node entry stays the default resolution").toBeTypeOf("string");
});

it("keeps every node builtin out of the graph reachable from the browser entry", async () => {
  const entry = await iconsExports();
  const browserFile = path.resolve(packageDir, String(entry.browser));
  const reachable = await walk(browserFile);
  expect(reachable.files.length, "the browser entry imports nothing, so this proves nothing").toBeGreaterThan(1);
  expect(
    reachable.nodeBuiltins,
    `reachable from ${path.relative(packageDir, browserFile)}: ${reachable.files.map((file) => path.relative(packageDir, file)).join(", ")}`
  ).toEqual([]);
});

it("still reaches the node loaders from the node entry, so the walk above is not passing on an empty graph", async () => {
  const entry = await iconsExports();
  const nodeFile = path.resolve(packageDir, String(entry.import ?? entry.default));
  const reachable = await walk(nodeFile);
  expect(reachable.nodeBuiltins).toEqual(expect.arrayContaining(["node:fs", "node:path"]));
});
