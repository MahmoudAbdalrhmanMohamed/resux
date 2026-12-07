import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { renderAppAsync } from "resuxjs/runtime";

// Regression: defineModel() returns a ref, exactly like ref() and useState(). The compiler's set of
// template ref bindings did not include it, so:
//   - `v-model="model"` compiled to `model = $event.target.value`, a reassignment of the const, and the
//     client build died with ILLEGAL_REASSIGNMENT ("`model` is declared here as const");
//   - `{{ model }}` rendered "[object Object]" instead of the value, in every component that used the
//     documented defineModel() macro (guide/components.md, reference/composables.md).

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const source = `<script setup>
const model = defineModel()
</script>
<template><div><p id="out">{{ model }}</p><input id="in" v-model="model" /></div></template>`;

async function renderModel(modelValue: string): Promise<string> {
  const component = compileVueSource(source, { file: "Model.vue", id: "m0", name: "Model" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".defmodel-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Model.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page,
    pageProps: { modelValue },
    components: {},
    modules: { m0: "/m0.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

describe("defineModel() is a template ref", () => {
  const component = compileVueSource(source, { file: "Model.vue", id: "m0", name: "Model" });

  it("writes the model through .value instead of reassigning the const", () => {
    const handler = /function __rx_inline_0[\s\S]*?\n\s*\}/.exec(component.clientSource)?.[0] ?? "";
    expect(handler).toContain("model.value =");
    expect(handler).not.toMatch(/(^|[^.\w])model\s*=\s*\$event/);
  });

  it("unwraps the model in a template expression", () => {
    const expression = component.expressions.find((entry) => entry.original === "model");
    expect(expression?.transformed).toBe("model.value");
  });

  it("server-renders the model value, not the ref object", async () => {
    const html = await renderModel("title");
    expect(html).toContain(">title<");
    expect(html).not.toContain("[object Object]");
  });
});
