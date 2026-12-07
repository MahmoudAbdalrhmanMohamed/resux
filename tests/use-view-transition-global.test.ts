import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// useViewTransition() is a documented page-level call (reference/view-transitions.md), no import. Every other
// page global is destructured from the setup context by the compiler; useViewTransition was not, so a page that
// called it threw ReferenceError while the route was being set up.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const source = `<script setup>
const transition = useViewTransition()
</script>
<template><main><p id="v">{{ transition ? 'has-transition' : 'none' }}</p></main></template>`;

describe("useViewTransition as a page global", () => {
  it("compiles a page that calls useViewTransition without an import", () => {
    const component = compileVueSource(source, { file: "Transition.vue", id: "v0", name: "Transition" });
    expect(component.serverSource).toMatch(/useDevice, \$device, useViewTransition/);
  });

  it("renders the page instead of throwing while the setup runs", async () => {
    const component = compileVueSource(source, { file: "Transition.vue", id: "v0", name: "Transition" });
    const dir = await mkdtemp(path.join(process.cwd(), "tests", ".useviewtransition-"));
    tempDirs.push(dir);
    const file = path.join(dir, "Transition.mjs");
    await writeFile(file, component.serverSource);
    const page = (await import(pathToFileURL(file).href)).default;
    const result = await renderAppAsync({
      page,
      pageProps: {},
      components: {},
      modules: { v0: "/v0.mjs" },
      route: { path: "/transition", params: {}, query: {}, fullPath: "/transition", origin: "https://example.com" } as never
    });
    expect(result.html).toContain('id="v"');
    expect(result.html).toContain("has-transition");
  });
});
