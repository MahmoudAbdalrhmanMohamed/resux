import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { compileVueFile, compileVueSource } from "resuxjs/compiler";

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

// compileVueFile takes the same options and forwards them. It accepted autoImports in its type and then dropped it on the
// way to compileVueSource, so a caller that passed it got a component whose imports were never declared, and nothing
// said so. These two cases drive the file entry, because the source entry cannot see either line.

async function withVueFile<T>(contents: string, run: (file: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-adapter-file-"));
  const file = path.join(dir, "Widget.vue");
  await writeFile(file, contents);
  try {
    return await run(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("compileVueFile forwards what its options accept", () => {
  it("declares the auto-imports the caller passed", async () => {
    // The script has to use the name: the compile declares the auto-imports a component actually reaches for, so a
    // component that never mentions useCounter would emit nothing whether or not the option was forwarded.
    const compiled = await withVueFile(
      '<script setup>\nconst { count } = useCounter();\n</script>\n<template><main><span>{{ count }}</span></main></template>',
      (file) => compileVueFile(file, {
        id: "components/Widget.vue",
        autoImports: [{ from: "resuxjs/runtime", name: "useCounter" }],
      }),
    );
    expect(compiled.serverSource).toContain("import { useCounter }");
  });

  it("warns about an island name the caller's list does not have", async () => {
    const warnings = await withVueFile(SOURCE, async (file) => {
      const lines: string[] = [];
      const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
        lines.push(args.map((arg) => String(arg)).join(" "));
      });
      try {
        await compileVueFile(file, { id: "pages/index.vue", islandNames: ["CounterIsland"] });
      } finally {
        spy.mockRestore();
      }
      return lines.filter((line) => line.includes("VueIsland"));
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("ProbeIsland");
  });
});
