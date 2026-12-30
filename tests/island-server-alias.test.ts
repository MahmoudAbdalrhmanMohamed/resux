import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";

// An island whose component imports through the app's own "@" or "~" root is rendered on the server like any other
// island. The island server build resolves those two specifiers itself, so they must never be treated as packages: an
// external predicate that runs on the raw specifier before the alias resolver rewrites it ships a specifier Node
// cannot resolve, the island renderer throws at request time, and the runtime quietly serves the island client-only.
// A page that resumes without its island's markup is exactly the degradation this framework exists to avoid, and it
// came with one console line.

async function buildAliasedIslandApp() {
  const root = path.join(os.tmpdir(), `resux-island-alias-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await mkdir(path.join(root, "shared"), { recursive: true });
  await writeFile(
    path.join(root, "shared", "label.ts"),
    `export const label = "from the shared module";\n`,
  );
  // An island that imports vue directly, which most islands with state in them do. "vue" is not an app alias: it stays
  // external and the bundle's own paths rewrite maps it to the framework subpath, so the artifact stays relocatable.
  await writeFile(
    path.join(root, "islands", "vue", "VueDirect.vue"),
    `<script setup lang="ts">
import { ref, computed } from "vue";
const count = ref(2);
const doubled = computed(() => count.value * 2);
</script>

<template><p class="vue-direct">{{ doubled }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Aliased.vue"),
    `<script setup lang="ts">
import { label as tildeLabel } from "~/shared/label";
import { label as atLabel } from "@/shared/label";
</script>

<template><p class="aliased">{{ tildeLabel }} {{ atLabel }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><VueIsland name="Aliased" /><VueIsland name="VueDirect" /></main></template>`,
  );
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await linkFrameworkIntoAppRoot(root);
  await buildProject(root);
  return root;
}

async function readAllFiles(dir: string, found: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await readAllFiles(full, found);
    } else {
      found.push(full);
    }
  }
  return found;
}

describe("an island's server build and the app's own import roots", () => {
  it("resolves \"@\" and \"~\" instead of shipping them as package specifiers", async () => {
    const root = await buildAliasedIslandApp();
    const files = await readAllFiles(path.join(root, ".resux", "server-bundle"));
    const unresolved: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["']([@~][^"']*)["']/g)) {
        unresolved.push(`${path.relative(root, file)}: ${match[1]}`);
      }
    }
    expect(unresolved).toEqual([]);
  }, 180_000);

  it("renders the island on the server, so its markup is served instead of dropped", async () => {
    const root = await buildAliasedIslandApp();
    // The renderer a bundled server imports: the same chunk the manifest's dynamic import reaches at request time.
    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const rendererFile = chunks.find((file) => path.basename(file).startsWith("Aliased-"));
    expect(rendererFile).toBeTruthy();
    const renderer = (await import(`${pathToFileURL(rendererFile as string).href}?t=${Date.now()}`)).default;
    const html = await renderer({});
    expect(html).toContain("from the shared module");
  }, 180_000);
});

describe("an island's server build and vue itself", () => {
  it("keeps vue external, so the chunk names the framework subpath and not a path on this machine", async () => {
    const root = await buildAliasedIslandApp();
    const files = await readAllFiles(path.join(root, ".resux", "server-bundle"));
    const absolute: string[] = [];
    for (const file of files) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["']([^"']+)["']/g)) {
        // A build machine's own paths in a shipped chunk: the artifact then only runs where it was built.
        if (match[1].startsWith("/") || match[1].includes("node_modules")) {
          absolute.push(`${path.relative(root, file)}: ${match[1]}`);
        }
      }
    }
    expect(absolute).toEqual([]);
  }, 180_000);

  it("renders an island that imports vue directly on the server", async () => {
    const root = await buildAliasedIslandApp();
    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const rendererFile = chunks.find((file) => path.basename(file).startsWith("VueDirect-"));
    expect(rendererFile).toBeTruthy();
    const renderer = (await import(`${pathToFileURL(rendererFile as string).href}?t=${Date.now()}`)).default;
    expect(await renderer({})).toContain("4");
  }, 180_000);
});
