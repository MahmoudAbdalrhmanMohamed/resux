import { afterEach, describe, expect, it, vi } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

function compile(template: string): string[] {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  compileVueSource(
    `<script setup lang="ts">\nconst items = ["a", "b"]\n</script>\n\n<template>\n${template}\n</template>`,
    { file: "List.vue", id: "m0", name: "List" },
  );
  return warn.mock.calls.map((call) => String(call[0]));
}

describe("compiler warning for components in v-for without :key", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns once per tag for a component in v-for without :key", () => {
    const warnings = compile(`<ul><Item v-for="i in items" :label="i" /><Item v-for="j in items" :label="j" /></ul>`);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("List.vue");
    expect(warnings[0]).toContain("<Item> inside v-for has no :key");
  });

  it("warns for a component nested inside a v-for element", () => {
    const warnings = compile(`<ul><li v-for="i in items"><Item :label="i" /></li></ul>`);
    expect(warnings.some((w) => w.includes("<Item>"))).toBe(true);
  });

  it("stays quiet with :key, outside v-for, and for built-in tags", () => {
    expect(compile(`<ul><Item v-for="i in items" :key="i" :label="i" /></ul>`)).toEqual([]);
    expect(compile(`<div><Item label="x" /></div>`)).toEqual([]);
    expect(compile(`<ul><li v-for="i in items"><ResuxLink to="/">x</ResuxLink></li></ul>`)).toEqual([]);
  });
});

describe("compiler warning reaches dynamic components and slot content", () => {
  afterEach(() => vi.restoreAllMocks());

  it("warns for <component is> inside v-for without :key", () => {
    const warnings = compile(`<ul><component v-for="i in items" is="Item" :label="i" /></ul>`);
    expect(warnings.some((w) => w.includes("<component> inside v-for has no :key"))).toBe(true);
  });

  it("warns for an unkeyed component inside the slot content of a keyed component in v-for", () => {
    const direct = compile(`<ul><List v-for="i in items" :key="i"><Item /></List></ul>`);
    expect(direct.some((w) => w.includes("<Item>"))).toBe(true);
    const named = compile(`<ul><List v-for="i in items" :key="i"><template #default><Item /></template></List></ul>`);
    expect(named.some((w) => w.includes("<Item>"))).toBe(true);
  });
});
