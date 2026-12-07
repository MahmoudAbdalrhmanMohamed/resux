import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";
import "resuxjs/aeo";

// useAeo() is documented as a page-level call (reference/aeo.md: `useAeo({ article: { headline } })`, no
// import). Every other page global is destructured from the setup context by the compiler; useAeo was not,
// so a page calling it threw ReferenceError at request time and the route answered 500 while the module's
// build-time files (sitemap, robots, llms.txt) kept working.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const source = `<script setup>
useAeo({ article: { headline: 'Audited page' } })
</script>
<template><main><h1 id="t">Aeo</h1></main></template>`;

describe("useAeo as a page global", () => {
  it("compiles a page that calls useAeo without an import", () => {
    const component = compileVueSource(source, { file: "Aeo.vue", id: "a0", name: "Aeo" });
    // The setup destructures the page globals from the setup context; useAeo has to be one of them.
    expect(component.serverSource).toMatch(/useI18n, useAeo, useDevice/);
  });

  it("writes the page's JSON-LD and canonical link into the rendered head", async () => {
    const component = compileVueSource(source, { file: "Aeo.vue", id: "a0", name: "Aeo" });
    const dir = await mkdtemp(path.join(process.cwd(), "tests", ".useaeo-"));
    tempDirs.push(dir);
    const file = path.join(dir, "Aeo.mjs");
    await writeFile(file, component.serverSource);
    const page = (await import(pathToFileURL(file).href)).default;
    const result = await renderAppAsync({
      page,
      pageProps: {},
      components: {},
      modules: { a0: "/a0.mjs" },
      runtimeConfig: { public: { aeo: { siteUrl: "https://example.com", name: "Example" } } },
      route: { path: "/aeo", params: {}, query: {}, fullPath: "/aeo", origin: "https://example.com" } as never
    });
    expect(result.html).toContain('id="t"');
    const head = JSON.stringify(result.head);
    expect(head).toContain("canonical");
    expect(head).toContain("https://example.com/aeo");
    expect(head).toContain("application/ld+json");
    expect(head).toContain("Audited page");
  });
});
