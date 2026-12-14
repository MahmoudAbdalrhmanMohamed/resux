// @vitest-environment happy-dom
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { symlink } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { buildProject } from "resuxjs/compiler";

// The island builds aliased `vue` to require.resolve("vue"), which answers with node_modules/vue/index.js: the CommonJS
// production build with the template compiler inside it. A CommonJS module cannot be tree-shaken, so every island
// shipped baseCompile, baseParse and createCompilerError even though @vitejs/plugin-vue compiles the island's template
// at build time and nothing in Resux offers runtime template compilation. The alias now points at the runtime-only ESM
// build, and these tests hold both halves of that: the compiler is gone from the output, and a normal SFC island still
// renders, mounts and handles a click.

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

const COUNTER = `<script setup lang="ts">
import { ref } from "vue";
const count = ref(0);
</script>
<template>
  <button class="counter" @click="count++">Clicked {{ count }}</button>
</template>
`;

async function buildIslandApp(): Promise<{ root: string; clientDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-vue-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  // The built island chunk imports "vue" as a bare specifier, so the app needs its own copy to resolve it when the
  // chunk is imported natively by this test.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "happy-dom"), path.join(root, "node_modules", "happy-dom"), "dir");
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-vue", private: true, type: "module" }));
  await writeFile(path.join(root, "islands", "vue", "Counter.vue"), COUNTER);
  await writeFile(
    path.join(root, "pages", "index.vue"),
    '<template><main><VueIsland name="Counter"><button class="counter">Clicked 0</button></VueIsland></main></template>',
  );
  await buildProject(root);
  return { root, clientDir: path.join(root, ".resux", "client") };
}

async function walk(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else out.push(full);
  }
  return out;
}

describe("the Vue an island ships", () => {
  it("carries no template compiler", async () => {
    const { clientDir } = await buildIslandApp();
    const files = (await walk(clientDir)).filter((file) => file.endsWith(".mjs"));
    expect(files.length).toBeGreaterThan(0);
    const offenders: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      for (const marker of ["baseCompile", "baseParse", "createCompilerError", "compileToFunction"]) {
        if (source.includes(marker)) offenders.push(`${path.basename(file)}:${marker}`);
      }
    }
    expect(offenders, "compiler markers in the client output").toEqual([]);
  }, 180000);

  it("still renders, mounts and handles a click", async () => {
    const { root, clientDir } = await buildIslandApp();
    const islandDir = path.join(clientDir, "runtime", "vue-islands");
    const chunks = (await readdir(islandDir)).filter((file) => file.endsWith(".mjs"));
    expect(chunks.length).toBe(1);
    const islandFile = path.join(islandDir, chunks[0]);
    expect((await stat(islandFile)).size).toBeGreaterThan(0);

    // The chunk is a browser module, so a plain Node process imports it with happy-dom globals: that is the only place
    // a bare "vue" specifier resolves the way the build expects.
    const driver = path.join(root, "mount-driver.mjs");
    await writeFile(
      driver,
      `import { Window } from "happy-dom";
const window = new Window({ url: "http://localhost/" });
for (const name of ["window", "document", "navigator", "Element", "HTMLElement", "SVGElement", "Node", "Text", "Comment", "CustomEvent", "Event", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"]) {
  if (name in window) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
}
const island = await import(${JSON.stringify(pathToFileURL(islandFile).href)});
const el = document.createElement("div");
document.body.appendChild(el);
island.mount(el, {});
const button = el.querySelector("button.counter");
const before = button ? button.textContent : null;
if (button) button.click();
await new Promise((resolve) => setTimeout(resolve, 30));
console.log(JSON.stringify({ before, after: button ? button.textContent : null, html: el.innerHTML.slice(0, 120) }));
`,
    );

    const child = spawnSync(process.execPath, [driver], { encoding: "utf8", timeout: 60000 });
    expect(child.stderr, child.stderr).not.toContain("Error");
    const result = JSON.parse(child.stdout.trim().split("\n").pop() || "{}") as { before?: string; after?: string };
    expect(result.before).toContain("Clicked 0");
    expect(result.after).toContain("Clicked 1");
  }, 180000);
});
