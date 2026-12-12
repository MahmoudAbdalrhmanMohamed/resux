import { readFileSync } from "node:fs";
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

  it("is what both scanner modules call, and neither declares its own", () => {
    const callSites = [
      new URL("../src/halal-core/scanner/scanContent.ts", import.meta.url),
      new URL("../src/halal-core/runtime/serializeRuntimeContent.ts", import.meta.url),
    ];
    for (const url of callSites) {
      const source = readFileSync(url, "utf8");
      expect(source).toContain('import { compareCodeUnits } from "../../core/text.js";');
      expect(source).not.toContain("function compareCodeUnits(");
    }
  });
});
