import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function makeProject(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-auto-import-${name}-${Date.now()}`);
  await mkdir(root, { recursive: true });
  await writeFile(
    path.join(root, "package.json"),
    JSON.stringify({ name, private: true, type: "module" }, null, 2),
    "utf8",
  );
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents, "utf8");
  }
  return root;
}

async function moduleUsing(outDir: string, needle: string): Promise<string> {
  const serverDir = path.join(outDir, "server");
  const moduleFiles = (await readdir(serverDir)).filter((entry) => /^m\d+\.mjs$/.test(entry));
  for (const entry of moduleFiles) {
    const source = await readFile(path.join(serverDir, entry), "utf8");
    if (source.includes(needle)) {
      return source;
    }
  }
  throw new Error(`no built module mentions ${needle}`);
}

describe("composables/, utils/ and shared/ auto-imports", () => {
  it("imports a used export from each directory, including one used only in the template", async () => {
    const root = await makeProject("auto-import-ok", {
      "composables/useGreeting.ts": 'export function useGreeting(name: string) { return `hello ${name}`; }\n',
      "utils/shout.ts": 'export function shout(value: string) { return value.toUpperCase(); }\n',
      "shared/flags.ts": 'export const FEATURE_FLAG = "flag-on";\n',
      "pages/index.vue": `<script setup lang="ts">
const greeting = useGreeting("auto");
const loud = shout("quiet");
</script>
<template><main><p>{{ greeting }}</p><p>{{ loud }}</p><p>{{ FEATURE_FLAG }}</p></main></template>`,
    });
    const outDir = path.join(root, ".resux");

    await buildProject(root, outDir);

    const source = await moduleUsing(outDir, "useGreeting");
    expect(source).toContain('from "./imported/composables/useGreeting.mjs"');
    expect(source).toContain('from "./imported/utils/shout.mjs"');
    expect(source).toContain('from "./imported/shared/flags.mjs"');
    await expect(stat(path.join(outDir, "server", "imported", "shared", "flags.mjs"))).resolves.toBeTruthy();
  }, 30000);

  it("keeps the runtime composable when a project export shadows its name", async () => {
    const root = await makeProject("auto-import-collision", {
      "composables/useState.ts": 'export function useState(): never { throw new Error("shadow called"); }\n',
      "pages/index.vue": `<script setup lang="ts">
const count = useState("collision-key", () => 7);
</script>
<template><main>{{ count }}</main></template>`,
    });
    const outDir = path.join(root, ".resux");

    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((value) => String(value)).join(" "));
    };
    try {
      await buildProject(root, outDir);
    } finally {
      console.warn = originalWarn;
    }

    const source = await moduleUsing(outDir, "collision-key");
    expect(source).not.toContain("imported/composables/useState.mjs");

    // The collision is reported rather than silently swallowed, and the warning names the project export and the
    // runtime built-in it lost to.
    const collisionWarning = warnings.find((line) => line.includes("useState") && line.includes("runtime built-in"));
    expect(collisionWarning).toBeTruthy();
    expect(collisionWarning).toContain("./composables/useState");
    expect(collisionWarning).toContain('"useState"');
  }, 30000);

  it("leaves a name the component declares itself alone", async () => {
    const root = await makeProject("auto-import-declared", {
      "composables/useGreeting.ts": 'export function useGreeting() { return "from-composable"; }\n',
      "pages/index.vue": `<script setup lang="ts">
function useGreeting() { return "local"; }
const value = useGreeting();
</script>
<template><main>{{ value }}</main></template>`,
    });
    const outDir = path.join(root, ".resux");

    await buildProject(root, outDir);

    const source = await moduleUsing(outDir, "useGreeting");
    expect(source).not.toContain("imported/composables/useGreeting.mjs");
  }, 30000);
});
