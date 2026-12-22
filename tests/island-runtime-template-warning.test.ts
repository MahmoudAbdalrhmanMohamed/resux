// @vitest-environment happy-dom
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";

// Island builds alias `vue` to its runtime-only build, so Vue's template compiler is no longer in the bundle. An SFC
// island is unaffected: @vitejs/plugin-vue compiles its template block at build time. A component that hands Vue a
// `template:` string is not: it needs the compiler, and without it it renders nothing. That component can live in a
// .js module or in the island's own <script>, so both are scanned, and the build names the file that carries the
// string so the project hears about it before it ships.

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

// A .vue island whose <script> builds a component with a template string: the shape that renders nothing and, before
// this check, warned about nothing.
const BROKEN_VUE_ISLAND = `<script setup lang="ts">
import { defineComponent } from "vue";
const Inner = defineComponent({ template: "<button class=\\"legacy\\">inner</button>" });
</script>
<template>
  <main><Inner /></main>
</template>
`;

// The runtime case below cannot use the in-islands shape any more: the build refuses it. The component still renders
// nothing when it is imported from outside the islands tree, which is what this fixture builds, so the evidence that a
// template string needs a compiler the island build does not include survives the new gate.
const SFC_USING_OUTSIDE_LEGACY = `<script setup lang="ts">
import LegacyButton from "../../components/LegacyButton.js";
</script>
<template>
  <main><LegacyButton label="Hi" /></main>
</template>
`;

type Fixture = { legacyJs?: boolean; brokenVue?: boolean; legacyOutsideIslands?: boolean };

async function buildIslandApp(fixture: Fixture = {}): Promise<string> {
  const { legacyJs = false, brokenVue = false, legacyOutsideIslands = false } = fixture;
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
  if (legacyJs) {
    await writeFile(path.join(root, "islands", "vue", "LegacyButton.js"), LEGACY_BUTTON);
    await writeFile(path.join(root, "islands", "vue", "Wrapper.vue"), SFC_USING_LEGACY);
  }
  if (legacyOutsideIslands) {
    await mkdir(path.join(root, "components"), { recursive: true });
    await writeFile(path.join(root, "components", "LegacyButton.js"), LEGACY_BUTTON);
    await writeFile(path.join(root, "islands", "vue", "Wrapper.vue"), SFC_USING_OUTSIDE_LEGACY);
  }
  if (brokenVue) {
    await writeFile(path.join(root, "islands", "vue", "Broken.vue"), BROKEN_VUE_ISLAND);
  }
  const islands = [
    '<VueIsland name="Counter"><button class="counter">Clicked 0</button></VueIsland>',
    ...(legacyJs || legacyOutsideIslands ? ['<VueIsland name="Wrapper"><p>legacy</p></VueIsland>'] : []),
    ...(brokenVue ? ['<VueIsland name="Broken"><p>broken</p></VueIsland>'] : []),
  ];
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main>${islands.join("")}</main></template>`);
  await buildProject(root);
  return root;
}

async function warningsFromBuild(fixture: Fixture = {}): Promise<string[]> {
  const warnings: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    await buildIslandApp(fixture);
  } finally {
    spy.mockRestore();
  }
  return warnings;
}

/** The build's refusal, as the message it threw. */
async function buildFailure(fixture: Fixture = {}): Promise<string> {
  try {
    await buildIslandApp(fixture);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  throw new Error("the build was expected to fail and did not");
}

describe("an island component that needs the template compiler", () => {
  // These two asserted the warning text until the contract changed from warn to error: a component that cannot render
  // at all is not a page that built. The assertion is the same one in the same place - the file is named, once - and the
  // build now stops instead of printing a line nobody reads.
  it("fails the build once and names the file", async () => {
    const message = await buildFailure({ legacyJs: true });
    expect(message).toContain(path.join("islands", "vue", "LegacyButton.js"));
    expect(message).toContain("template string");
    expect(message).toContain("cannot render anything");
    expect(message.match(/LegacyButton\.js/g)?.length).toBe(1);
  }, 180000);

  it("fails the build for a .vue island whose script carries a template string", async () => {
    const message = await buildFailure({ brokenVue: true });
    expect(message).toContain(path.join("islands", "vue", "Broken.vue"));
    expect(message).toContain("template string");
    expect(message).toContain("cannot render anything");
  }, 180000);

  it("says nothing for an SFC island with a normal template block", async () => {
    const warnings = await warningsFromBuild();
    expect(warnings.filter((warning) => warning.includes("template string"))).toEqual([]);
  }, 180000);
});

describe("what the component actually does at runtime", () => {
  it("renders nothing for the template-string component", async () => {
    const root = await buildIslandApp({ legacyOutsideIslands: true });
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
