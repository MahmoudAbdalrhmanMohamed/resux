import { describe, expect, it, vi } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";

// islands/vue/a/b/Deep.vue mounts as ABDeep, so a page writing name="Deep" rendered 200 with no island and a warning
// that said only that no island had that name. The name an island mounts under is not the file name a reader sees, so
// the warning lists the islands the project defines.

function compile(template: string, islandNames: string[]): string[] {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  });
  try {
    compileVueSource(`<template>${template}</template>`, {
      file: "pages/index.vue",
      id: "p1",
      name: "Page",
      islandNames,
    });
  } finally {
    spy.mockRestore();
  }
  return lines.filter((line) => line.includes("has no island by that name"));
}

describe("an unresolved <VueIsland> name", () => {
  it("names the islands the project defines, so the joined name is visible", () => {
    const messages = compile('<main><VueIsland name="Deep" /></main>', ["ABDeep", "Counter"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Islands in this project: ABDeep, Counter.");
    // The existing guidance is kept: where islands live and how a nested file is named.
    expect(messages[0]).toContain("islands/vue");
    expect(messages[0]).toContain("AdminCounter");
  });

  it("says the project defines none when it defines none", () => {
    const messages = compile('<main><VueIsland name="Counter" /></main>', []);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("This project defines no islands.");
  });

  it("says nothing when the name resolves", () => {
    expect(compile('<main><VueIsland name="Counter" /></main>', ["Counter"])).toHaveLength(0);
  });

  it("names five and counts the rest, so a long list cannot swallow the warning", () => {
    const islands = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta", "Eta", "Theta"];
    const messages = compile('<main><VueIsland name="Missing" /></main>', islands);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Islands in this project: Alpha, Beta, Delta, Epsilon, Eta, and 3 more.");
  });
});
