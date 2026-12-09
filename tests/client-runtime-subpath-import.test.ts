import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

// A composable is a browser module that is not an SFC and not a plugin, so its imports are resolved by the
// client build itself rather than rewritten by the framework compiler.
function composableImporting(specifier: string, helper = "useState"): string {
  return `import { ${helper} } from "${specifier}";
export function useCounter() {
  const count = ${helper}("count", () => 0);
  return { count, bump() { count.value = (count.value ?? 0) + 1; } };
}
`;
}

const PAGE = `<script setup>
import { useCounter } from "../composables/useCounter";
const counter = useCounter();
const count = counter.count;
function bump() { counter.bump(); }
</script>
<template><main><button id="bump" @click="bump">{{ count }}</button></main></template>`;

async function createApp(name: string, composable: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-client-runtime-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name: `client-runtime-${name}`, private: true, type: "module" }));
  await write(root, "composables/useCounter.ts", composable);
  await write(root, "pages/index.vue", PAGE);
  // An installed app resolves "resuxjs" and "resuxjs/runtime" from node_modules; without the link the build
  // fails on resolution instead of on the runtime the specifier pulls in.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  return root;
}

async function clientFiles(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await clientFiles(full)));
    else found.push(full);
  }
  return found;
}

// The chunk that carries the page's own handler code, found by the composable's own identifier.
async function pageChunk(root: string): Promise<string> {
  for (const file of await clientFiles(path.join(root, ".resux", "client"))) {
    const source = await readFile(file, "utf8");
    if (source.includes("useCounter")) return source;
  }
  throw new Error(`no client chunk carried the page's composable under ${root}`);
}

describe("the framework specifiers a browser module can import", () => {
  it("resolves resuxjs/runtime to the shared client runtime, the same as the bare resuxjs entry", async () => {
    const subpath = await createApp("subpath", composableImporting("resuxjs/runtime"));
    const bare = await createApp("bare", composableImporting("resuxjs"));
    await buildProject(subpath, path.join(subpath, ".resux"));
    await buildProject(bare, path.join(bare, ".resux"));

    const subpathChunk = await pageChunk(subpath);
    const bareChunk = await pageChunk(bare);

    // Before the alias the subpath pulled a second copy of the server runtime into the page chunk: 6054 B raw
    // against 2244 B, carrying the setup-context throw that fired on the first click.
    expect(subpathChunk).not.toContain("is only available while executing a Resux component setup");
    expect(subpathChunk).toBe(bareChunk);
  }, 120000);

  it("fails the build when browser code imports a helper the client runtime does not export", async () => {
    // readBody is used in the body, so the compiler keeps the import instead of eliding it as unused.
    const root = await createApp("guard", composableImporting("resuxjs/runtime", "readBody"));
    await expect(buildProject(root, path.join(root, ".resux"))).rejects.toThrow(
      /Cannot import readBody from "resuxjs" or "resuxjs\/runtime" in browser code/,
    );
  }, 120000);
});
