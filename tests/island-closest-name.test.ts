import { describe, expect, it, vi } from "vitest";
import { compileVueSource } from "../src/compiler/index.js";

// The list of islands a project defines is capped at five names, so with fifteen islands a typo could name a line that
// does not include the island it meant. The suggestion is computed over every name, so the name to write is on the
// line even when the cap hides it.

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

const MANY = ["Alpha", "Beta", "Counter", "Delta", "Epsilon", "Zeta", "Eta", "Theta", "Iota", "Kappa", "Lambda", "Mu", "Nu", "Xi", "Omicron"];

describe("a name that no island has", () => {
  it("suggests the island the typed name is a prefix of, even when the cap hides it from the list", () => {
    // Counter is the third of fifteen, so it is inside the five named - the point of the case is that the suggestion
    // comes from the full set, which this asserts by using a name past the cap.
    const messages = compile('<main><VueIsland name="Omicr" /></main>', MANY);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Did you mean Omicron?");
    expect(messages[0]).toContain("and 10 more");
    expect(messages[0]).not.toContain("Omicron,");
  });

  it("suggests the nearest name when the typed name is not a prefix", () => {
    const messages = compile('<main><VueIsland name="Countre" /></main>', MANY);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Did you mean Counter?");
  });

  it("suggests the only island when the project defines exactly one", () => {
    const messages = compile('<main><VueIsland name="Countr" /></main>', ["Counter"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Islands in this project: Counter.");
    expect(messages[0]).toContain("Did you mean Counter?");
  });

  it("names all five when the project defines exactly five, and suggests one of them", () => {
    const five = ["Alpha", "Beta", "Counter", "Delta", "Epsilon"];
    const messages = compile('<main><VueIsland name="Countr" /></main>', five);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Islands in this project: Alpha, Beta, Counter, Delta, Epsilon.");
    expect(messages[0]).not.toContain("more.");
    expect(messages[0]).toContain("Did you mean Counter?");
  });

  it("says nothing about a name that is nowhere near an island", () => {
    const messages = compile('<main><VueIsland name="Widget" /></main>', ["Counter"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toContain("Did you mean");
  });

  it("says nothing when two islands share the prefix, rather than guessing between them", () => {
    const messages = compile('<main><VueIsland name="Count" /></main>', ["Counter", "CounterTwo"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).not.toContain("Did you mean");
  });

  it("says nothing when the project defines no islands", () => {
    const messages = compile('<main><VueIsland name="Counter" /></main>', []);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("This project defines no islands.");
    expect(messages[0]).not.toContain("Did you mean");
  });

describe("a short typed name", () => {
  it("gets no suggestion, because two edits reach an unrelated island", () => {
    for (const [typed, islands] of [["Q", ["Ab"]], ["XY", ["AB"]], ["Tab", ["Nav"]]] as const) {
      const messages = compile(`<main><VueIsland name="${typed}" /></main>`, [...islands]);
      expect(messages).toHaveLength(1);
      expect(messages[0], `${typed} against ${islands.join(", ")}`).not.toContain("Did you mean");
    }
  });

  it("still gets one when the name is one edit from an island", () => {
    const messages = compile('<main><VueIsland name="Alfa" /></main>', ["Alpha"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Did you mean Alpha?");
  });
});

describe("where the suggestion sits in the line", () => {
  it("comes straight after the sentence that reports the problem, before where islands live", () => {
    const messages = compile('<main><VueIsland name="Countr" /></main>', ["Counter"]);
    expect(messages).toHaveLength(1);
    const line = messages[0];
    expect(line.indexOf("Did you mean Counter?")).toBeGreaterThan(line.indexOf("never mounts"));
    expect(line.indexOf("Did you mean Counter?")).toBeLessThan(line.indexOf("islands/vue"));
  });

  it("does not name the misspelled path when it is naming the right one", () => {
    const messages = compile('<main><VueIsland name="Countr" /></main>', ["Counter"]);
    expect(messages[0]).not.toContain("islands/vue/Countr.vue");
    // The guidance about where islands live and how a nested file is named is still there.
    expect(messages[0]).toContain("islands/vue/admin/Counter.vue is named AdminCounter");
  });

  it("keeps the move-it-here sentence when there is no suggestion to offer", () => {
    const messages = compile('<main><VueIsland name="Widget" /></main>', ["Counter"]);
    expect(messages[0]).toContain("islands/vue/Widget.vue would be one");
  });
});

describe("two islands equally close to the typed name", () => {
  it("suggests neither, because a tie is a guess", () => {
    const messages = compile('<main><VueIsland name="Goo" /></main>', ["Boo", "Foo"]);
    expect(messages).toHaveLength(1);
    // Both are one edit from Goo, and the line names both in the list, so a reader can see why nothing was picked.
    expect(messages[0]).not.toContain("Did you mean");
    expect(messages[0]).toContain("Islands in this project: Boo, Foo.");
  });

  it("still suggests the single nearest when the other is further away", () => {
    const messages = compile('<main><VueIsland name="Goo" /></main>', ["Boo", "Zed"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("Did you mean Boo?");
  });
});
});
