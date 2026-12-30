import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { islandServerAliases, isIslandServerAlias } from "resuxjs/compiler";
import { buildFixtureApp, readAllFiles } from "./helpers/fixture-app.js";

// An island's server build resolved vue, "@" and "~" and nothing else. An alias an app configures through a module -
// the same extendViteConfig the browser build honours - reached the browser build and the app's own server build but
// never the island server build, so an island importing through it shipped the raw specifier: the bundled server called
// it external (it starts with neither "." nor "/"), the island renderer threw at request time, and the page resumed
// without the island's markup. Same defect as #1183, for every alias the framework did not hardcode.

const LABEL = `custom-alias-${Math.random().toString(36).slice(2, 8)}`;

const appFiles = (): Record<string, string> => ({
  "lib/label.ts": `export const label = "${LABEL}";\n`,
  "modules/alias.ts": `import path from "node:path";

export default {
  name: "custom-alias",
  setup(_options: unknown, resux: any) {
    resux.extendViteConfig((config: any) => {
      config.resolve = config.resolve ?? {};
      config.resolve.alias = [
        ...(config.resolve.alias ?? []),
        { find: "#lib", replacement: path.join(resux.rootDir, "lib") }
      ];
    });
  }
};
`,
  "islands/vue/Badge.vue": `<script setup lang="ts">
import { label } from "#lib/label";
</script>

<template><p class="badge">{{ label }}</p></template>
`,
  "pages/index.vue": `<template><main><VueIsland name="Badge" /></main></template>`,
});

const buildApp = (): Promise<string> => buildFixtureApp("resux-custom-alias", appFiles(), 'export default defineResuxConfig({ modules: ["./modules/alias.ts"] })');

describe("an alias the app configures itself", () => {
  it("resolves in the island server build, so the island renders on the server", async () => {
    const root = await buildApp();
    const chunks = await readAllFiles(path.join(root, ".resux", "server-bundle", "chunks"));
    const badge = chunks.find((file) => path.basename(file).startsWith("Badge-"));
    expect(badge, "the island has a server chunk").toBeTruthy();
    const render = (await import(`${pathToFileURL(badge as string).href}?t=${Date.now()}`)).default;
    // Importing the chunk is the assertion: today it names "#lib/label" and Node throws ERR_MODULE_NOT_FOUND here,
    // which is what the bundled server did at request time.
    expect(await render({})).toContain(LABEL);
  }, 180_000);

  it("never ships the raw specifier in the server bundle", async () => {
    const root = await buildApp();
    const offenders: string[] = [];
    for (const file of await readAllFiles(path.join(root, ".resux", "server-bundle"))) {
      const source = await readFile(file, "utf8");
      for (const match of source.matchAll(/from\s*["'](#[^"']+)["']/g)) {
        offenders.push(`${path.relative(root, file)}: ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  }, 180_000);
});

// Not a change this branch makes, and pinned so it cannot become one: an alias whose target does not exist already
// stops the build, in the client build, naming the import - the island build is never reached. What this branch changes
// is which aliases resolve when the island build does run, so the loud failure stays loud.
describe("an alias that points at nothing", () => {
  it("stops the build naming the import, in the client build, before the island build runs", async () => {
    const files = appFiles();
    files["modules/alias.ts"] = `import path from "node:path";

export default {
  name: "broken-alias",
  setup(_options: unknown, resux: any) {
    resux.extendViteConfig((config: any) => {
      config.resolve = config.resolve ?? {};
      config.resolve.alias = [
        ...(config.resolve.alias ?? []),
        { find: "#missing", replacement: path.join(resux.rootDir, "nothing-here") }
      ];
    });
  }
};
`;
    files["islands/vue/Badge.vue"] = `<script setup lang="ts">
import { label } from "#missing/label";
</script>

<template><p class="badge">{{ label }}</p></template>
`;
    const failure = await buildFixtureApp(
      "resux-broken-alias",
      files,
      'export default defineResuxConfig({ modules: ["./modules/alias.ts"] })',
    ).then(() => null, (error: Error) => error);
    expect(failure, "the build stops rather than shipping an island with no markup").toBeTruthy();
    expect(failure?.message).toContain("#missing/label");
    // Pinned by the assertion, not only by the name: the failure has to be the client build's, which is the one that
    // runs before the island build and names the import.
    expect(failure?.message).toContain("client build");
  }, 180_000);
});

describe("the alias list the island server build resolves", () => {
  const root = path.join(path.sep, "app");

  it("keeps vue, @ and ~ first and in their order, so an app alias cannot outrank them", () => {
    const aliases = islandServerAliases(root, [
      { find: "@", replacement: "/somewhere/else" },
      { find: "#lib", replacement: "/app/lib" },
    ]);
    expect(aliases.slice(0, 3).map((alias) => alias.find)).toEqual([/^vue$/, "@", "~"]);
    // Matching is first-match-wins, so the framework's "@" is the one that resolves: the app's entry is kept behind it
    // rather than dropped, and every other entry the app added follows.
    expect(aliases.map((alias) => alias.find)).toEqual([/^vue$/, "@", "~", "@", "#lib"]);
    expect(aliases[4]).toEqual({ find: "#lib", replacement: "/app/lib" });
  });

  it("is exactly the three hardcoded entries when the app configures none", () => {
    // The byte-identical promise rests on this: an app with no alias must hand the server build the same list it got
    // before the plumbing existed, in the same order.
    expect(islandServerAliases(root)).toEqual([
      { find: /^vue$/, replacement: expect.any(String) },
      { find: "@", replacement: expect.any(String) },
      { find: "~", replacement: expect.any(String) },
    ]);
  });

  it("treats an app alias target as an app module, and leaves vue and package targets external", () => {
    const appAliases = [
      { find: "#lib", replacement: path.join(root, "lib") },
      { find: /^@ui\//, replacement: path.join(root, "ui") },
      { find: "#pkg", replacement: path.join(root, "node_modules", "some-package") },
    ];
    expect(isIslandServerAlias("#lib/label", root, appAliases)).toBe(true);
    expect(isIslandServerAlias("#lib", root, appAliases)).toBe(true);
    expect(isIslandServerAlias("@ui/button", root, appAliases)).toBe(true);
    // vue has to stay external: the bundle's own paths rewrite maps it to the framework subpath, which keeps the
    // artifact relocatable.
    expect(isIslandServerAlias("vue", root, appAliases)).toBe(false);
    // An alias pointing into node_modules is a package Node can load: inlining it would change the artifact.
    expect(isIslandServerAlias("#pkg/thing", root, appAliases)).toBe(false);
    expect(isIslandServerAlias("lodash", root, appAliases)).toBe(false);
  });
});
