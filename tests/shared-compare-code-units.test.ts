import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareCodeUnits } from "../dist/core/text.js";

/**
 * The halal scanners each carried an identical private `compareCodeUnits`: one in
 * `src/halal-core/scanner/scanContent.ts` for directory listings, one in
 * `src/halal-core/runtime/serializeRuntimeContent.ts` for serialized keys. Two copies of a comparator is the shape
 * where one of them quietly stops matching the other, so it moved to `src/core/text.ts` and both import it.
 *
 * This test holds two things the type checker cannot: that the ordering is byte-for-byte what the old copies produced,
 * and that the two call sites no longer declare a copy of their own.
 */

/**
 * Every TypeScript file under `src/`, as `[relativePath, text]`. The sweep is the point of the case below: a list of
 * modules to check is a list somebody has to remember to extend, and the copy that went unnoticed was in the one module
 * nobody thought to name.
 */
function readSources(directory = new URL("../src/", import.meta.url)): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const url = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, directory);
    if (entry.isDirectory()) {
      entries.push(...readSources(url));
    } else if (entry.name.endsWith(".ts")) {
      entries.push([url.pathname.slice(url.pathname.indexOf("/src/") + 1), readFileSync(url, "utf8")]);
    }
  }
  return entries;
}

describe("compareCodeUnits", () => {
  it("orders by UTF-16 code unit, not by locale", () => {
    // A locale-aware comparator puts "a" before "Z". A code-unit comparator puts "Z" first, which is why a bare
    // `.sort()` on strings is a trap: it reads as alphabetical and is not.
    expect(compareCodeUnits("Z", "a")).toBe(-1);
    expect(compareCodeUnits("a", "Z")).toBe(1);
    expect(["b", "A", "a", "B"].sort(compareCodeUnits)).toEqual(["A", "B", "a", "b"]);
    expect(compareCodeUnits("ä", "z")).toBe(1);
    expect(compareCodeUnits("a", "ab")).toBe(-1);
    expect(compareCodeUnits("ab", "a")).toBe(1);
    expect(compareCodeUnits("same", "same")).toBe(0);
    expect(compareCodeUnits("", "")).toBe(0);
    expect(compareCodeUnits("", "a")).toBe(-1);
  });

  it("keeps the exact order the scanner and serializer produced before the move", () => {
    // Recorded from the two local copies at the commit before the shared export: the same list, the same order.
    const names = ["zod", "Zod", "a", "A", "@scope/pkg", "node_modules", "_x", "~y", "é", "e"];
    expect([...names].sort(compareCodeUnits)).toEqual([
      "@scope/pkg",
      "A",
      "Zod",
      "_x",
      "a",
      "e",
      "node_modules",
      "zod",
      "~y",
      "é",
    ]);
  });

  it("is the only comparator in the tree, apart from the client runtime's own copy", () => {
    // Swept rather than named: the two halal modules were checked by name, which is how the copy in src/fonts/index.ts
    // went unnoticed while this test stayed green. A source-text sweep catches the next declaration wherever it lands.
    const declarations = readSources().filter(([, source]) => source.includes("function compareCodeUnits("));
    expect(declarations.map(([file]) => file)).toEqual([
      "src/core/text.ts",
      // The one justified copy: the client runtime is a second hand-written source that ships to the browser and cannot
      // import a Node-side module, so it carries its own comparator and its own tests.
      "src/runtime/client-source/part-02.ts",
    ]);
  });

  it("is what the scanner, the serializer and the fonts module import", () => {
    const callSites = [
      ["src/halal-core/scanner/scanContent.ts", "../../core/text.js"],
      ["src/halal-core/runtime/serializeRuntimeContent.ts", "../../core/text.js"],
      ["src/fonts/index.ts", "../core/text.js"],
    ] as const;
    for (const [file, specifier] of callSites) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      expect(source, file).toContain(`import { compareCodeUnits } from "${specifier}";`);
      expect(source, file).not.toContain("function compareCodeUnits(");
      // No input reaches the tiebreak differently under a locale comparator, so text is the only place this can be held:
      // swapping the shared comparator for `localeCompare` at one of these sites leaves every behavioural test green.
      expect(source, file).not.toContain("localeCompare");
    }
  });
});
