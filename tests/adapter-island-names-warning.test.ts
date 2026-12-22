import { describe, expect, it, vi } from "vitest";
import { compileVueSource } from "resuxjs/compiler";

// The adapter is the entry an external tool or a custom build drives: compileVueSource/compileVueFile take one file and
// return one component. It cannot discover islands - there is no project root to look in - so the island names have to
// arrive from the caller. They did not, which meant the CLI warned about an island name that resolves to nothing and
// the adapter, the path a stranger meets first, said nothing at all.

const SOURCE = `<template><main><VueIsland name="ProbeIsland" /><span>page</span></main></template>`;

function compile(islandNames?: string[]): string[] {
  const warnings: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    compileVueSource(SOURCE, { file: "pages/index.vue", id: "pages/index.vue", name: "Index", islandNames });
  } finally {
    spy.mockRestore();
  }
  return warnings.filter((line) => line.includes("VueIsland"));
}

describe("the compiler adapter and island names", () => {
  it("warns when the island name is not one the project has", () => {
    const warnings = compile(["CounterIsland"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("ProbeIsland");
    expect(warnings[0]).toContain("islands/vue/ProbeIsland.vue");
  });

  it("is silent when the name is a real island", () => {
    expect(compile(["ProbeIsland"])).toHaveLength(0);
  });
});
