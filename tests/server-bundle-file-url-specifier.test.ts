import { describe, expect, it } from "vitest";
import { buildProject, fileUrl } from "resuxjs/compiler";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";
import { readAllFiles } from "./helpers/fixture-app.js";

// A file:// specifier in a page or an island names a file on the machine that built the artifact. The server bundle's
// external predicate calls anything that starts with neither "." nor "/" a package, so a file URL was shipped as it was:
// the artifact then imported a path that exists only where it was built, and every route that reached it failed with
// ERR_MODULE_NOT_FOUND. The guard inlines a file URL the build can read from inside the app root, and refuses one it
// cannot read, or one outside the root, naming the file - an artifact that carries a file from outside the app only runs
// on the machine that built it, which is the property the output's paths rewrite exists to keep.

const LABEL = `file-url-${Math.random().toString(36).slice(2, 8)}`;

async function scaffold(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-file-url-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await mkdir(path.join(root, "lib"), { recursive: true });
  await writeFile(path.join(root, "lib", "label.ts"), `export const label = "${LABEL}";\n`, "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})", "utf8");
  return root;
}

const island = (specifier: string): string => `<script setup lang="ts">
import { label } from ${JSON.stringify(specifier)};
</script>

<template><p class="badge">{{ label }}</p></template>
`;

describe("a file URL a project module imports", () => {
  it("is inlined when the file is inside the app root, so the artifact carries no path from the build machine", async () => {
    const root = await scaffold();
    // fileUrl() is the compiler's own way of spelling a file URL, so the test asks the question the compiler does
    // rather than one hand-written URL that happens to look the same.
    await writeFile(path.join(root, "islands", "vue", "Badge.vue"), island(fileUrl(path.join(root, "lib", "label.ts"))), "utf8");
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Badge" /></main></template>`, "utf8");
    await linkFrameworkIntoAppRoot(root);
    await buildProject(root);

    const offenders: string[] = [];
    for (const file of await readAllFiles(path.join(root, ".resux", "server-bundle"))) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["'](file:[^"']+)["']/g)) {
        offenders.push(`${path.relative(root, file)}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);

    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const badge = chunks.find((file) => path.basename(file).startsWith("Badge-"));
    expect(badge, "the island has a server chunk").toBeTruthy();
    const render = (await import(`${pathToFileURL(badge as string).href}?t=${Date.now()}`)).default;
    expect(await render({})).toContain(LABEL);
    await rm(root, { recursive: true, force: true });
  }, 180_000);

  it("is refused, naming the file, when it points outside the app root", async () => {
    const root = await scaffold();
    const outside = await mkdtemp(path.join(os.tmpdir(), "resux-file-url-outside-"));
    const outsideFile = path.join(outside, "label.ts");
    await writeFile(outsideFile, `export const label = "${LABEL}";\n`, "utf8");
    await writeFile(path.join(root, "islands", "vue", "Badge.vue"), island(fileUrl(outsideFile)), "utf8");
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Badge" /></main></template>`, "utf8");
    await linkFrameworkIntoAppRoot(root);
    const failure = await buildProject(root).then(() => null, (error: Error) => error);
    expect(failure, "the build stops instead of shipping a path from this machine").toBeTruthy();
    // Named, whichever guard gets there first: the client build refuses a module outside the root before the island
    // build runs, and the server build's own refusal is the net under it.
    expect(failure?.message).toContain("label.ts");
    expect(failure?.message).toContain(path.basename(outside));
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }, 180_000);

  // #1189: an extensionless import that resolves to a JSON file was staged as a file URL of the build machine and
  // shipped, so the bundled server failed to import at all and every route answered 500. The guard inlines a file URL
  // inside the app root, so the bundled artifact now carries the JSON instead of a path. It does not change how the
  // import is staged, so the non-bundled server's copy still names the file URL: #1189 stays open for that path.
  it("carries no path from this machine for an extensionless import that resolves to JSON", async () => {
    const root = await scaffold();
    await mkdir(path.join(root, "utils"), { recursive: true });
    await writeFile(path.join(root, "utils", "data.json"), `{ "price": 42 }\n`, "utf8");
    await writeFile(
      path.join(root, "islands", "vue", "Badge.vue"),
      `<script setup lang="ts">\nimport data from "~/utils/data";\n</script>\n\n<template><p class="badge">{{ data.price }}</p></template>\n`,
      "utf8",
    );
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Badge" /></main></template>`, "utf8");
    await linkFrameworkIntoAppRoot(root);
    await buildProject(root);

    const offenders: string[] = [];
    for (const file of await readAllFiles(path.join(root, ".resux", "server-bundle"))) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["'](file:[^"']+)["']/g)) offenders.push(match[1]);
    }
    expect(offenders).toEqual([]);

    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const badge = chunks.find((file) => path.basename(file).startsWith("Badge-"));
    expect(badge, "the island has a server chunk").toBeTruthy();
    const render = (await import(`${pathToFileURL(badge as string).href}?t=${Date.now()}`)).default;
    expect(await render({})).toContain("42");
    await rm(root, { recursive: true, force: true });
  }, 180_000);

  it("is refused, naming the file, when the file it names is not there", async () => {
    const root = await scaffold();
    const missing = path.join(root, "lib", "not-here.ts");
    await writeFile(path.join(root, "islands", "vue", "Badge.vue"), island(fileUrl(missing)), "utf8");
    await writeFile(path.join(root, "pages", "index.vue"), `<template><main><VueIsland name="Badge" /></main></template>`, "utf8");
    await linkFrameworkIntoAppRoot(root);
    const failure = await buildProject(root).then(() => null, (error: Error) => error);
    expect(failure, "the build stops instead of shipping a dead path").toBeTruthy();
    expect(failure?.message).toContain("not-here.ts");
    await rm(root, { recursive: true, force: true });
  }, 180_000);
});
