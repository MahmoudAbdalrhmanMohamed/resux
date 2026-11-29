import { afterEach, describe, expect, it, vi } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(template: string): string[] {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  compileVueSource(
    `<script setup lang="ts">\nconst items = ["a", "b"]\n</script>\n\n<template>\n${template}\n</template>`,
    { file: "List.vue", id: "m0", name: "List" },
  );
  const texts = warn.mock.calls.map((call) => String(call[0])).filter((text) => text.includes("has slot content"));
  warn.mockRestore();
  return texts;
}

describe("compiler warning for components with slot content inside v-for", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns once per tag for a keyed component with default slot content", () => {
    const warnings = compile(`<ul><Card v-for="i in items" :key="i">{{ i }}</Card><Card v-for="j in items" :key="j">{{ j }}</Card></ul>`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("List.vue");
    expect(warnings[0]).toContain("<Card> inside v-for has slot content");
  });

  it("warns for named and scoped slots and for <component is>", () => {
    expect(compile(`<ul><Card v-for="i in items" :key="i"><template #header>{{ i }}</template></Card></ul>`)).toHaveLength(1);
    expect(compile(`<ul><Card v-for="i in items" :key="i"><template #default="{ row }">{{ row }}</template></Card></ul>`)).toHaveLength(1);
    expect(compile(`<ul><component v-for="i in items" :key="i" is="Card">{{ i }}</component></ul>`)).toHaveLength(1);
  });

  it("warns for a component with slot content nested inside another component's slot", () => {
    const warnings = compile(`<ul><li v-for="i in items"><Outer :key="i"><Inner>{{ i }}</Inner></Outer></li></ul>`);
    expect(warnings.some((w) => w.includes("<Outer>"))).toBe(true);
    expect(warnings.some((w) => w.includes("<Inner>"))).toBe(true);
  });

  it("stays quiet without slot content, outside v-for, and for built-in tags", () => {
    expect(compile(`<ul><Card v-for="i in items" :key="i" :label="i" /></ul>`)).toEqual([]);
    expect(compile(`<div><Card>text</Card></div>`)).toEqual([]);
    expect(compile(`<ul><li v-for="i in items"><ResuxLink to="/">{{ i }}</ResuxLink></li></ul>`)).toEqual([]);
  });
});
