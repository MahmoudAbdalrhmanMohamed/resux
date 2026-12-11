import { describe, expect, it } from "vitest";
import { clientRuntimePart02 } from "../src/runtime/client-source/part-02.js";
import { clientRuntimePart03 } from "../src/runtime/client-source/part-03.js";
import { clientRuntimePart07 } from "../src/runtime/client-source/part-07.js";

// Three client-runtime sorts order strings to make a stable value: a serialized child's props, an image
// signature's extra modifiers, and a package cache key's CSS list. All three need code-unit order and
// must not become localeCompare, which would make those values depend on the host's ICU data.
//
// This guard is static on purpose. The image signature is hashed into a URL and the cache key is internal,
// so a behavioural assertion would only restate the digest; what has to stay true is that each site names
// its comparator and that the comparator is code-unit order. Swapping any site back to a bare sort, or the
// helper for localeCompare, fails here.
describe("client runtime sorts", () => {
  it("states the comparator at each site", () => {
    expect(clientRuntimePart07).toContain("Object.keys(item).sort(compareCodeUnits)");
    expect(clientRuntimePart03).toContain(".sort(compareCodeUnits);");
    expect(clientRuntimePart02).toContain('normalizePackageCssInput(options.css).sort(compareCodeUnits).join(",")');
  });

  it("leaves no bare sort of strings in the client runtime", () => {
    for (const [name, source] of [
      ["part-02", clientRuntimePart02],
      ["part-03", clientRuntimePart03],
      ["part-07", clientRuntimePart07],
    ] as const) {
      expect(source, name).not.toMatch(/\.sort\(\)/);
    }
  });

  it("compares by code unit, not locale", () => {
    expect(clientRuntimePart02).toContain("function compareCodeUnits(a, b) {");
    expect(clientRuntimePart02).toContain("if (a < b) return -1;");
    expect(clientRuntimePart02).toContain("if (a > b) return 1;");
  });
});
