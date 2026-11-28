import { describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { defineComponent, renderAppAsync, type TemplateNode } from "resuxjs/runtime";

// `v-for="i in 5"` is valid in Vue and Nuxt and counts from 1. Resux expands a plain integer literal at
// compile time into an array, so the runtime stays arrays-only and pays nothing for it.

function compile(template: string) {
  return compileVueSource(`<template>${template}</template>`, { file: "/tmp/Range.vue", id: "range", name: "Range" });
}

describe("v-for numeric range", () => {
  it("expands an integer literal into an array at compile time", () => {
    const component = compile(`<ul><li v-for="n in 3" :key="n">{{ n }}</li></ul>`);
    expect(component.serverSource).toContain("[1, 2, 3]");
  });

  it("also expands with an index alias and the 'of' form", () => {
    const component = compile(`<ul><li v-for="(n, i) of 2">{{ n }}-{{ i }}</li></ul>`);
    expect(component.serverSource).toContain("[1, 2]");
  });

  it("leaves array sources and identifiers unchanged", () => {
    const component = compile(`<ul><li v-for="n in items">{{ n }}</li><li v-for="m in [7, 8]">{{ m }}</li></ul>`);
    expect(component.serverSource).toContain("items");
    expect(component.serverSource).toContain("[7, 8]");
  });

  it("rejects a range above the limit with a clear error", () => {
    expect(() => compile(`<ul><li v-for="n in 1001">{{ n }}</li></ul>`)).toThrow(/limited to 1000/);
  });

  it("renders one element per number on the server", async () => {
    const template: TemplateNode[] = [{
      type: "element", tag: "ul", attrs: [], events: [], children: [{
        type: "element", tag: "li", attrs: [], events: [],
        for: { source: "[1, 2, 3]", value: "n", blockId: "b0" },
        children: [{ type: "interpolation", expression: "n", bindingId: "b1" }],
      }],
    }];
    const page = defineComponent({ id: "p1", name: "Page", file: "Page.vue", handlers: [], template, async script() { return {}; } });
    const result = await renderAppAsync({
      page, components: {}, modules: { p1: "/p1.mjs" },
      route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
    });
    const html = typeof result === "string" ? result : (result as { html: string }).html;
    expect((html.match(/<li/g) ?? []).length).toBe(3);
  });
});
