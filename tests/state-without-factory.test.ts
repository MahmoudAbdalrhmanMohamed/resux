import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// Regression: useState(key) and useGlobalState(key) are documented with an optional factory
// (reference/composables.md: `useState<T>(key, factory?)`, and for global state "the first call wins: if it
// omits the factory, the key is initialized to undefined"). The runtime validated that undefined initial
// value as if it had to be JSON serialisable and threw `useState("x") must be JSON serializable`, so a page
// answered 500 whenever a scope picked a key up without a factory.

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function render(script: string, template: string): Promise<string> {
  const component = compileVueSource(`<script setup>\n${script}\n</script>\n<template>${template}</template>`, {
    file: "S.vue",
    id: "m0",
    name: "S",
  });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".nofactory-"));
  tempDirs.push(dir);
  const file = path.join(dir, "S.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page,
    components: {},
    modules: { m0: "/m0.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

describe("a factory-less state key", () => {
  it("renders instead of throwing for useState", async () => {
    const html = await render(`const step = useState("step")`, `<p id="step">[{{ step }}]</p>`);
    expect(html).toContain('<p id="step">');
  });

  it("renders instead of throwing for useGlobalState", async () => {
    const html = await render(`const session = useGlobalState("session")`, `<p id="session">[{{ session }}]</p>`);
    expect(html).toContain('<p id="session">');
  });

  it("still rejects a value that cannot be serialised when a factory is given", async () => {
    await expect(render(`const bad = useState("bad", () => new Set([1]))`, `<p>{{ bad }}</p>`))
      .rejects.toThrow(/must be JSON serializable/);
  });
});
