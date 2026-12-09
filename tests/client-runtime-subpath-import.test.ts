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

const REACTIVITY_PAGE = `<script setup>
import { useCounter } from "../composables/useCounter";
const counter = useCounter();
const count = counter.count;
const double = counter.double;
function bump() { counter.bump(); }
</script>
<template><main><button id="bump" @click="bump">{{ count }} {{ double }}</button></main></template>`;

const REACTIVITY_COMPOSABLE = (specifier: string) => `import { ref, computed } from "${specifier}";
export function useCounter() {
  const count = ref(0);
  const double = computed(() => count.value * 2);
  return { count, double, bump() { count.value += 1; } };
}
`;

async function createApp(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-client-runtime-${name}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
  await write(root, "package.json", JSON.stringify({ name: `client-runtime-${name}`, private: true, type: "module" }));
  for (const [file, source] of Object.entries(files)) {
    await write(root, file, source);
  }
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

async function build(root: string): Promise<void> {
  await buildProject(root, path.join(root, ".resux"));
}

describe("the framework specifiers a browser module can import", () => {
  it("resolves resuxjs/runtime to the shared client runtime, the same as the bare resuxjs entry", async () => {
    const subpath = await createApp("subpath", {
      "composables/useCounter.ts": composableImporting("resuxjs/runtime"),
      "pages/index.vue": PAGE,
    });
    const bare = await createApp("bare", {
      "composables/useCounter.ts": composableImporting("resuxjs"),
      "pages/index.vue": PAGE,
    });
    await build(subpath);
    await build(bare);

    const subpathChunk = await pageChunk(subpath);
    const bareChunk = await pageChunk(bare);

    // Before the alias the subpath pulled a second copy of the server runtime into the page chunk: 6054 B raw
    // against 2244 B, carrying the setup-context throw that fired on the first click.
    expect(subpathChunk).not.toContain("is only available while executing a Resux component setup");
    expect(subpathChunk).toBe(bareChunk);
  }, 120000);

  // ref and computed are public exports of both entries, so the subpath must keep building for them and get the
  // same cheap chunk: the first version of the import guard rejected them as server-only, which was wrong.
  it("keeps the isomorphic reactivity helpers building from the subpath", async () => {
    const subpath = await createApp("reactivity-subpath", {
      "composables/useCounter.ts": REACTIVITY_COMPOSABLE("resuxjs/runtime"),
      "pages/index.vue": REACTIVITY_PAGE,
    });
    const bare = await createApp("reactivity-bare", {
      "composables/useCounter.ts": REACTIVITY_COMPOSABLE("resuxjs"),
      "pages/index.vue": REACTIVITY_PAGE,
    });
    await build(subpath);
    await build(bare);

    expect(await pageChunk(subpath)).toBe(await pageChunk(bare));
  }, 120000);

  it("fails the build when browser code imports a helper the client runtime does not export", async () => {
    // readBody is used in the body, so the compiler keeps the import instead of eliding it as unused.
    const root = await createApp("guard", {
      "composables/useCounter.ts": composableImporting("resuxjs/runtime", "readBody"),
      "pages/index.vue": PAGE,
    });
    await expect(build(root)).rejects.toThrow(
      /Cannot import readBody from "resuxjs" or "resuxjs\/runtime" in browser code/,
    );
  }, 120000);
});

// Each of these builds on main and must keep building: a guard that fires on legitimate code is worse than the
// gap it closes, and every one of these is code a real app writes.
describe("code the import guard must leave alone", () => {
  it("an import type from the subpath", async () => {
    const root = await createApp("silent-import-type", {
      "composables/useCounter.ts": `import type { PageMeta } from "resuxjs/runtime";
import { useState } from "resuxjs/runtime";
export function useCounter(): { count: ReturnType<typeof useState<number>>; meta: PageMeta | null } {
  const count = useState("count", () => 0);
  return { count, meta: null };
}
`,
      "pages/index.vue": PAGE,
    });
    await build(root);
  }, 120000);

  it("a plain import used only in a type position", async () => {
    const root = await createApp("silent-type-position", {
      "composables/useCounter.ts": `import { PageMeta } from "resuxjs/runtime";
import { useState } from "resuxjs/runtime";
export function useCounter() {
  const count = useState("count", () => 0);
  const meta: PageMeta | null = null;
  return { count, meta };
}
`,
      "pages/index.vue": PAGE,
    });
    await build(root);
  }, 120000);

  it("a namespace import from the subpath", async () => {
    const root = await createApp("silent-namespace", {
      "composables/useCounter.ts": `import * as resux from "resuxjs/runtime";
export function useCounter() {
  const count = resux.useState("count", () => 0);
  return { count, framework: typeof resux };
}
`,
      "pages/index.vue": PAGE,
    });
    await build(root);
  }, 120000);

  it("a node_modules package that imports the subpath", async () => {
    const root = await createApp("silent-node-modules", {
      "composables/useCounter.ts": `import { helper } from "some-resux-helper";
import { useState } from "resuxjs/runtime";
export function useCounter() {
  const count = useState("count", () => 0);
  return { count, helper: helper() };
}
`,
      "pages/index.vue": PAGE,
    });
    await write(root, "node_modules/some-resux-helper/package.json", JSON.stringify({ name: "some-resux-helper", version: "1.0.0", type: "module", main: "index.js" }));
    await write(root, "node_modules/some-resux-helper/index.js", `import { readBody } from "resuxjs/runtime";\nexport function helper() { return typeof readBody; }\n`);
    await build(root);
  }, 120000);

  it("a script setup block importing the subpath", async () => {
    const root = await createApp("silent-script-setup", {
      "pages/index.vue": `<script setup>
import { useState } from "resuxjs/runtime";
const count = useState("count", () => 0);
function bump() { count.value = (count.value ?? 0) + 1; }
</script>
<template><main><button id="bump" @click="bump">{{ count }}</button></main></template>`,
    });
    await build(root);
  }, 120000);

  it("a server handler importing a server-only helper", async () => {
    const root = await createApp("silent-server-handler", {
      "composables/useCounter.ts": composableImporting("resuxjs/runtime"),
      "pages/index.vue": PAGE,
      "server/api/echo.post.ts": `import { readBody } from "resuxjs/runtime";\nexport default defineEventHandler(async (event) => ({ echo: await readBody(event) }));\n`,
    });
    await build(root);
  }, 120000);
});
