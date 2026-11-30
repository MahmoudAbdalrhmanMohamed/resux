import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// A browser bundle that imports one helper such as `useRoute` or `watch` from
// "resuxjs/runtime" must not keep the whole reactivity core alive. Top-level
// calls are kept by bundlers unless they are marked pure, and what they reference
// is kept with them. These tests read the built output, like the fonts/icons/i18n test.
function readDist(file: string): string {
  return readFileSync(new URL(`../dist/${file}`, import.meta.url), "utf8");
}

describe("runtime top-level calls stay tree-shakeable", () => {
  it("marks the module-level ref and async-context storage in the runtime as pure", () => {
    const source = readDist("runtime/index.js");
    expect(source).toMatch(/const fallbackResuxError = \/\* @__PURE__ \*\/ ref\(/);
    expect(source).toMatch(/const resuxAsyncContextStorage = \/\* @__PURE__ \*\/ createResuxAsyncContextStorage\(\)/);
  });

  it("marks the collection instrumentations in reactivity as pure", () => {
    const source = readDist("reactivity/reactive.js");
    expect(source).toMatch(/const mutableCollectionInstrumentations = \/\* @__PURE__ \*\/ createCollectionInstrumentations\(false\)/);
    expect(source).toMatch(/const readonlyCollectionInstrumentations = \/\* @__PURE__ \*\/ createCollectionInstrumentations\(true\)/);
  });
});
