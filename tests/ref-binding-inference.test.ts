import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// Regression: the compiler decides which setup bindings are refs from a fixed list of factory calls.
// Two documented shapes were missing from it, so their templates printed the raw ref object:
//   - useGlobalState(key, factory) (reference/composables.md, guide/state.md) -> "[object Object]"
//   - the async-data pattern the docs show, where the resource is awaited through a variable:
//     const request = useFetch(url); const { data, pending } = await request (reference/composables.md)

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function render(source: string): Promise<string> {
  const component = compileVueSource(source, { file: "R.vue", id: "m0", name: "R" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".refbind-"));
  tempDirs.push(dir);
  const file = path.join(dir, "R.mjs");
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

const transforms = (source: string) => {
  const component = compileVueSource(source, { file: "R.vue", id: "m0", name: "R" });
  return new Map(component.expressions.map((entry) => [entry.original, entry.transformed]));
};

describe("useGlobalState is a template ref", () => {
  const source = `<script setup>
const session = useGlobalState("session", () => ({ hits: 3 }))
</script>
<template><p id="hits">{{ session.hits }}</p></template>`;

  it("unwraps the global ref in a template expression", () => {
    expect(transforms(source).get("session.hits")).toBe("session.value.hits");
  });

  it("server-renders the value inside the global state", async () => {
    const html = await render(source);
    expect(html).toContain(">3<");
    expect(html).not.toContain("[object Object]");
  });
});

describe("an async-data resource awaited through a variable", () => {
  const source = `<script setup>
const request = useAsyncData("stats", async () => ({ ok: true, users: 4 }))
const { data, pending } = await request
</script>
<template><p id="data">{{ data.users }}</p><p id="pending">{{ pending }}</p></template>`;

  it("unwraps the destructured refs", () => {
    const map = transforms(source);
    expect(map.get("data.users")).toBe("data.value.users");
    expect(map.get("pending")).toBe("pending.value");
  });

  it("server-renders the resolved data and the pending flag", async () => {
    const html = await render(source);
    expect(html).toContain(">4<");
    expect(html).toContain(">false<");
    expect(html).not.toContain("[object Object]");
  });
});
