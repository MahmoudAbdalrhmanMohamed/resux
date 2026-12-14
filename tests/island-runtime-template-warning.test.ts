// @vitest-environment happy-dom
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// Island builds alias `vue` to its runtime-only build, so Vue's template compiler is no longer in the bundle. An SFC
// island is unaffected: @vitejs/plugin-vue compiles its template at build time. A component that hands Vue a
// `template:` string is not: it needs the compiler, and without it it fails in the browser instead of at build. The
// build now names the file that carries the string so the project hears about it before it ships.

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

const LEGACY_BUTTON = `export default {
  name: "LegacyButton",
  props: { label: { type: String, default: "Legacy" } },
  template: "<button class=\\"legacy\\">{{ label }}</button>"
};
`;

const SFC_USING_LEGACY = `<script setup lang="ts">
import LegacyButton from "./LegacyButton.js";
</script>
<template>
  <main><LegacyButton label="Hi" /></main>
</template>
`;

async function buildIslandApp(withLegacyComponent: boolean): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-island-template-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.join(REPO_ROOT, "node_modules", "vue"), path.join(root, "node_modules", "vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "@vue"), path.join(root, "node_modules", "@vue"), "dir");
  await symlink(path.join(REPO_ROOT, "node_modules", "happy-dom"), path.join(root, "node_modules", "happy-dom"), "dir");
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-template", private: true, type: "module" }));
  await writeFile(path.join(root, "islands", "vue", "Counter.vue"), COUNTER);
  if (withLegacyComponent) {
    await writeFile(path.join(root, "islands", "vue", "LegacyButton.js"), LEGACY_BUTTON);
    await writeFile(path.join(root, "islands", "vue", "Wrapper.vue"), SFC_USING_LEGACY);
  }
  await writeFile(
    path.join(root, "pages", "index.vue"),
    withLegacyComponent
      ? '<template><main><VueIsland name="Counter"><button class="counter">Clicked 0</button></VueIsland><VueIsland name="Wrapper"><p>legacy</p></VueIsland></main></template>'
      : '<template><main><VueIsland name="Counter"><button class="counter">Clicked 0</button></VueIsland></main></template>',
  );
  await buildProject(root);
  return root;
}

async function warningsFromBuild(withLegacyComponent: boolean): Promise<string[]> {
  const warnings: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    await buildIslandApp(withLegacyComponent);
  } finally {
    spy.mockRestore();
  }
  return warnings;
}

describe("an island component that needs the template compiler", () => {
  it("warns once at build time and names the file", async () => {
    const warnings = await warningsFromBuild(true);
    const hits = warnings.filter((warning) => warning.includes("template string"));
    expect(hits.length).toBe(1);
    expect(hits[0]).toContain(path.join("islands", "vue", "LegacyButton.js"));
    expect(hits[0]).toContain("renders nothing");
  }, 180000);

  it("says nothing for an SFC island", async () => {
    const warnings = await warningsFromBuild(false);
    expect(warnings.filter((warning) => warning.includes("template string"))).toEqual([]);
  }, 180000);
});

describe("what the component actually does at runtime", () => {
  it("renders nothing for the template-string component", async () => {
    const root = await buildIslandApp(true);
    const islandDir = path.join(root, ".resux", "client", "runtime", "vue-islands");
    const chunks = (await readdir(islandDir)).filter((file) => file.endsWith(".mjs"));
    const wrapper = chunks.find((file) => file.startsWith("Wrapper"));
    expect(wrapper, chunks.join(",")).toBeTruthy();
    const driver = path.join(root, "mount-driver.mjs");
    await writeFile(
      driver,
      `import { Window } from "happy-dom";
const window = new Window({ url: "http://localhost/" });
for (const name of ["window", "document", "navigator", "Element", "HTMLElement", "SVGElement", "Node", "Text", "Comment", "CustomEvent", "Event", "MutationObserver", "requestAnimationFrame", "cancelAnimationFrame"]) {
  if (name in window) Object.defineProperty(globalThis, name, { value: window[name], configurable: true, writable: true });
}
const messages = [];
const original = console.warn;
console.warn = (...args) => { messages.push(args.map(String).join(" ")); };
const island = await import(${JSON.stringify(pathToFileURL(path.join(islandDir, wrapper)).href)});
const el = document.createElement("div");
document.body.appendChild(el);
island.mount(el, {});
await new Promise((resolve) => setTimeout(resolve, 50));
console.warn = original;
console.log(JSON.stringify({ html: el.innerHTML.trim(), messages: messages.join(" | ").slice(0, 300) }));
`,
    );
    const child = spawnSync(process.execPath, [driver], { encoding: "utf8", timeout: 60000 });
    expect(child.stderr).not.toContain("Error");
    const result = JSON.parse(child.stdout.trim().split("\n").pop() || "{}") as { html?: string; messages?: string };
    // Nothing renders: the component leaves an empty placeholder comment where its template should be, and a
    // production build strips Vue's dev warning, so the page is simply blank there.
    expect(result.html).not.toContain("legacy");
    expect(result.html).toContain("<!---->");
    expect(result.messages).toContain("runtime compilation is not supported");
  }, 180000);
});
