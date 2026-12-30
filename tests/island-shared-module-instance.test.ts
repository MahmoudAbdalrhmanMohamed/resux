import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { linkFrameworkIntoAppRoot } from "./helpers/app-root-framework.js";
import { waitForAnnouncedDevServerUrl } from "./helpers/dev-server-url.js";
import { freePort } from "./helpers/free-port.js";

// A module with module-level state - a singleton, a registry, a store, a cache, a scheduler - is evaluated once per
// page, however many islands reach it and by whichever specifier. The page has one module record per URL, so the
// guarantee is structural: the module lives in one chunk file and every island entry and handler imports that file.
// It was established by trapping window.__THREE__ on a live site where two copies of three were being blamed on the
// island bundler; the duplication turned out to be two copies of three inside the app's own vendor files. This pins
// the framework's half of that, because the next change to the island bundler could break it silently: two islands
// holding two instances of a store still render, and the bug shows up as state that does not cross between them.

const MARKER = "__resux_shared_instance_probe";
// The built CLI: `resux dev` is the pipeline under test, and the dev server compiles the fixture itself.
const cliBin = path.join(path.resolve(import.meta.dirname, ".."), "dist", "bin.js");

async function buildTwoIslandApp() {
  const root = path.join(os.tmpdir(), `resux-island-shared-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await mkdir(path.join(root, "shared"), { recursive: true });
  // The stand-in for three: module-level state, written on evaluation.
  await writeFile(
    path.join(root, "shared", "singleton.ts"),
    `const g = globalThis as unknown as Record<string, number>;
g["${MARKER}"] = (g["${MARKER}"] ?? 0) + 1;
export const instances = () => g["${MARKER}"] ?? 0;\n`,
  );
  // Reached statically by one island and through a dynamic import by the other, which is how an island with a lazily
  // loaded scene reaches a library the rest of the page imports directly.
  await writeFile(
    path.join(root, "shared", "chain.ts"),
    `export { instances } from "./singleton";\n`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Direct.vue"),
    `<script setup lang="ts">
import { instances } from "~/shared/singleton";
</script>

<template><p class="direct">{{ instances() }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "islands", "vue", "Lazy.vue"),
    `<script setup lang="ts">
import { ref, onMounted } from "vue";
const seen = ref(0);
onMounted(async () => {
  const chain = await import("~/shared/chain");
  seen.value = chain.instances();
});
</script>

<template><p class="lazy">{{ seen }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<script setup lang="ts">
import { instances } from "~/shared/singleton";
</script>

<template><main><p class="page">{{ instances() }}</p><VueIsland name="Direct" /><VueIsland name="Lazy" /></main></template>
`,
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

describe("a module shared by two islands and a page", () => {
  it("is emitted once, in one chunk, and every entry imports that chunk", async () => {
    const root = await buildTwoIslandApp();
    const files = await readAllFiles(path.join(root, ".resux", "client"));
    const carrying: string[] = [];
    for (const file of files) {
      if ((await readFile(file, "utf8")).includes(MARKER)) {
        carrying.push(path.relative(path.join(root, ".resux", "client"), file));
      }
    }
    // One file holds the module's code. A second copy is a second evaluation, whatever the URLs say.
    expect(carrying.filter((file) => !file.endsWith(".map"))).toHaveLength(1);

    const manifest = await import(
      `${pathToFileURL(path.join(root, ".resux", "server", "manifest.mjs")).href}?t=${Date.now()}`
    );
    const islands = manifest.vueIslands as Record<string, string>;
    expect(Object.keys(islands).sort()).toEqual(["Direct", "Lazy"]);
    // Both islands resolve to distinct entry files, and neither entry carries the module's code: each imports the one
    // chunk that does, so both share its instance.
    expect(islands.Direct).not.toBe(islands.Lazy);
    const chunk = carrying[0];
    const chunkName = path.basename(chunk);
    for (const entry of [islands.Direct, islands.Lazy]) {
      const source = await readFile(path.join(root, ".resux", "client", entry.replace(/^\/__resux\//, "")), "utf8");
      expect(source).not.toContain(MARKER);
      expect(source).toContain(chunkName);
    }
  }, 180_000);
});

// The same guarantee on the dev server, measured rather than assumed. Dev serves each island as its own module graph
// through Vite, so a module two islands import is one record only if both islands resolve it to the same URL - the
// document's module map keys on the URL, and two URLs for one file is two evaluations, whatever the file says. The
// production case above pins the bundled output; this pins the path a developer runs, over the app's own "@" and "~"
// aliases and a relative path, plus the dynamic import an island with a lazily loaded scene uses.

const DEV_MARKER = "__resux_shared_instance_probe";

async function buildDevTwoIslandApp(): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-island-dev-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "islands", "vue"), { recursive: true });
  await mkdir(path.join(root, "shared"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "island-dev-fixture", type: "module" }), "utf8");
  await writeFile(
    path.join(root, "shared", "singleton.ts"),
    `const g = globalThis as unknown as Record<string, number>;
g["${DEV_MARKER}"] = (g["${DEV_MARKER}"] ?? 0) + 1;
export const instances = () => g["${DEV_MARKER}"] ?? 0;\n`,
  );
  await writeFile(path.join(root, "shared", "chain.ts"), `export { instances } from "./singleton";\n`);
  // The negative control: the same code in a second file. Two files are two module records, so a count that calls this
  // one shared would be counting nothing. The islands below reach it from exactly one of them.
  await writeFile(
    path.join(root, "shared", "singleton-copy.ts"),
    `const g = globalThis as unknown as Record<string, number>;
g["${DEV_MARKER}"] = (g["${DEV_MARKER}"] ?? 0) + 1;
export const instances = () => g["${DEV_MARKER}"] ?? 0;\n`,
  );
  for (const [name, importLine] of [
    ["Direct", 'import { instances } from "~/shared/singleton";'],
    ["AliasAt", 'import { instances } from "@/shared/singleton";'],
    ["Relative", 'import { instances } from "../../shared/singleton";'],
    ["Copy", 'import { instances } from "../../shared/singleton-copy";'],
  ]) {
    await writeFile(
      path.join(root, "islands", "vue", `${name}.vue`),
      `<script setup lang="ts">\n${importLine}\n</script>\n\n<template><p class="${name.toLowerCase()}">{{ instances() }}</p></template>\n`,
    );
  }
  await writeFile(
    path.join(root, "islands", "vue", "Lazy.vue"),
    `<script setup lang="ts">
import { ref, onMounted } from "vue";
const seen = ref(0);
onMounted(async () => {
  const chain = await import("~/shared/chain");
  seen.value = chain.instances();
});
</script>

<template><p class="lazy">{{ seen }}</p></template>
`,
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main><VueIsland name="Direct" /><VueIsland name="AliasAt" /><VueIsland name="Relative" /><VueIsland name="Lazy" /><VueIsland name="Copy" /></main></template>
`,
  );
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({})`);
  await linkFrameworkIntoAppRoot(root);
  return root;
}

/**
 * The key a module URL is counted by: the file it names, spelled the way the platform names files.
 *
 * Windows reaches one file under many spellings - drive-letter case, an 8.3 short name, a temp directory behind a
 * junction - and a count that treated each spelling as its own record would fail on the platform instead of on the
 * framework. Only spelling is folded: the path through `realpath`, separators, and case, which is the rule the platform
 * itself applies. A query is not spelling and stays in the key, because it makes a different module URL in a document's
 * module map. Two different files never fold together, so the copy island below still counts as its own record.
 */
async function moduleKey(url: string, platform: NodeJS.Platform = process.platform): Promise<string> {
  const parsed = new URL(url);
  const pathname = decodeURIComponent(parsed.pathname);
  // Vite serves a file outside its root as /@fs/<absolute path>, so the path keeps its leading separator - except on
  // Windows, where it is written as /@fs/C:/... and the separator in front of the drive letter is not part of it.
  let fsPath = pathname.startsWith("/@fs/") ? pathname.slice("/@fs".length) : null;
  if (fsPath !== null && /^\/[A-Za-z]:/.test(fsPath)) {
    fsPath = fsPath.slice(1);
  }
  let resolved = pathname;
  if (fsPath !== null) {
    try {
      resolved = await realpath(fsPath);
    } catch {
      // A URL that names no file on this machine keeps the spelling the server gave it.
      resolved = fsPath;
    }
  }
  const key = `${parsed.origin}${resolved.replace(/\\/g, "/")}${parsed.search}`;
  return platform === "win32" ? key.toLowerCase() : key;
}

/** The records, each with every URL that produced it, so a failure names both spellings instead of only a count. */
function describeRecords(records: Map<string, Set<string>>): string {
  return [...records].map(([key, urls]) => `${key}\n    from ${[...urls].join("\n         ")}`).join("\n");
}

function record(records: Map<string, Set<string>>, key: string, url: string): void {
  const urls = records.get(key) ?? new Set<string>();
  urls.add(url);
  records.set(key, urls);
}

/** Every module URL a page's module map reaches from `entry`, following static and dynamic imports inside the app. */
async function reachableModuleUrls(origin: string, entry: string): Promise<Map<string, string>> {
  const seen = new Map<string, string>();
  const queue = [new URL(entry, origin).href];
  while (queue.length > 0 && seen.size < 200) {
    const url = queue.shift()!;
    if (seen.has(url)) continue;
    const response = await fetch(url);
    if (!response.ok) {
      seen.set(url, "");
      continue;
    }
    const code = await response.text();
    seen.set(url, code);
    // The installed dependencies are not followed: vue and the runtime are reached through one URL each by
    // construction, and walking their bundles costs seconds per run and answers nothing this test asks.
    if (url.includes("/node_modules/")) continue;
    for (const match of code.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)) {
      const specifier = match[1]!;
      if (specifier.startsWith(".")) queue.push(new URL(specifier, url).href);
      else if (specifier.startsWith("/")) queue.push(new URL(specifier, origin).href);
    }
  }
  return seen;
}

it("gives the dev server one module record too, by whichever specifier the islands reach it", async () => {
  const root = await buildDevTwoIslandApp();
  const port = await freePort();
  const child = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port)], {
    cwd: root,
    env: { ...process.env, NO_COLOR: "1" },
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    const origin = await waitForAnnouncedDevServerUrl({ readOutput: () => output, child });
    const shared = new Map<string, Set<string>>();
    const sharedUrls = new Set<string>();
    const copies = new Map<string, Set<string>>();
    const copyUrls = new Set<string>();
    for (const island of ["Direct", "AliasAt", "Relative", "Lazy"]) {
      const graph = await reachableModuleUrls(origin, `/__resux/vue-islands/${island}.mjs`);
      for (const [url, code] of graph) {
        if (code.includes(DEV_MARKER)) {
          sharedUrls.add(url);
          record(shared, await moduleKey(url), url);
        }
      }
    }
    // Two questions, asked separately, because one can be true while the other is not.
    //
    // A browser's module map keys on the URL exactly as written, so one evaluation needs one URL - not one file. Two
    // URLs that a platform folds together still evaluate twice in the page, and a test that only asked the folded
    // question would report that as one record.
    expect(sharedUrls.size, `the dev server served the shared module at ${sharedUrls.size} URLs:\n${[...sharedUrls].join("\n")}`)
      .toBe(1);
    // And the folded question, which is what "one file" means on a platform that spells a path several ways: reached
    // through "~", through "@", through a relative path and through a dynamic import, one file. Both messages carry the
    // URLs, so a red run names the spellings instead of only the count.
    expect(shared.size, `the dev server reached the shared module under ${shared.size} records:\n${describeRecords(shared)}`)
      .toBe(1);
    const copyGraph = await reachableModuleUrls(origin, "/__resux/vue-islands/Copy.mjs");
    for (const [url, code] of copyGraph) {
      if (code.includes(DEV_MARKER)) {
        copyUrls.add(url);
        record(copies, await moduleKey(url), url);
      }
    }
    // The counting method itself: a second file holding the same code is a second record, and this walk finds it. A
    // walk that could not tell the difference - or a normalisation that folded two files together - would report one
    // record for the copy as well.
    expect(copyUrls.size, `the copy island should be served at one URL:\n${[...copyUrls].join("\n")}`).toBe(1);
    expect(copies.size, `the copy island should be one record of its own:\n${describeRecords(copies)}`).toBe(1);
    expect([...copyUrls][0]).not.toBe([...sharedUrls][0]);
  } finally {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
  }
}, 240_000);

// The rule above, checked without a Windows runner: two spellings of one path fold together where the platform folds
// case, and stay two records where it does not. A normalisation that folded more than spelling would also merge the two
// files in the case above, which is why that assertion is separate.
it("folds Windows spellings of one file and keeps two files apart", async () => {
  const upper = "http://127.0.0.1:1/@fs/C:/Users/App/shared/Singleton.ts";
  const lower = "http://127.0.0.1:1/@fs/c:/users/app/shared/singleton.ts";
  expect(await moduleKey(upper, "win32")).toBe(await moduleKey(lower, "win32"));
  expect(await moduleKey(upper, "linux")).not.toBe(await moduleKey(lower, "linux"));
  const otherFile = "http://127.0.0.1:1/@fs/c:/users/app/shared/singleton-copy.ts";
  expect(await moduleKey(upper, "win32")).not.toBe(await moduleKey(otherFile, "win32"));
  // A query is a different module URL, not a spelling of the same one.
  expect(await moduleKey(`${upper}?t=1`, "win32")).not.toBe(await moduleKey(`${upper}?t=2`, "win32"));

  // Why the case above asserts on the raw URLs before the folded ones: these two spellings fold to one record, and a
  // browser whose module map keys on the URL would still evaluate the file twice. A test that only asked the folded
  // question would call this one record and stay green through it.
  const raw = new Set([upper, lower]);
  const folded = new Map<string, Set<string>>();
  for (const url of raw) {
    record(folded, await moduleKey(url, "win32"), url);
  }
  expect(raw.size).toBe(2);
  expect(folded.size).toBe(1);
});

// The same guarantee on the production server, where it did not hold: the server bundle's own chunks import the entry
// by its plain path, so an entry loaded with the revision query the runtime used to append was a second module record -
// the page rendered against one and every island against the other. A module with module-level state reached by both
// was evaluated twice, and the browser (which has one) hydrated against markup carrying the second value.
it("evaluates a module shared with an island once when the server renders the page", async () => {
  const root = await buildTwoIslandApp();
  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request, response) => { handler(request, response); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    const origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const globals = globalThis as unknown as Record<string, number>;
    delete globals[MARKER];
    const html = await (await fetch(`${origin}/`)).text();
    // The page renders the module's value, and so does each island the server renders. One record means one number.
    const page = /class="page"[^>]*>(?:<span[^>]*>)?(\d+)/.exec(html)?.[1];
    const islands = [...html.matchAll(/data-rx-vue-island="([^"]+)"[^>]*>(?:<p[^>]*>)?(\d*)/g)]
      .filter((match) => match[2] !== "")
      .map((match) => `${match[1]}=${match[2]}`);
    expect(page).toBe("1");
    // Lazy's 0 is its own ref, filled from the dynamic import after mount, so the server has nothing to show there.
    expect(islands).toEqual(["Direct=1", "Lazy=0"]);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 180_000);
