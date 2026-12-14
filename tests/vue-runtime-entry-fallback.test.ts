import { describe, expect, it, vi } from "vitest";
import {
  VUE_FULL_ENTRY,
  VUE_RUNTIME_ENTRY,
  resetVueRuntimeFallbackWarning,
  resolveVueRuntimeEntry,
  vueRuntimeEntry,
} from "../src/compiler/vueRuntimeEntry.js";

// Island builds alias `vue` to its runtime-only ESM build. If that subpath does not resolve, the old full-build
// resolution comes back and the 52 KB template compiler returns with it. The fallback has to be visible: it warns once
// per build and names both the entry it wanted and the one it used.
//
// The failure cannot happen on Vue 3.5.x, because ./dist/* is in the exports map, so these tests drive the resolver
// with a throwing stand-in rather than a broken install.

const FULL_BUILD_PATH = "/app/node_modules/vue/index.js";

function resolverThatMissesSubpath(specifier: string): string {
  if (specifier === VUE_RUNTIME_ENTRY) throw new Error("ERR_PACKAGE_PATH_NOT_EXPORTED");
  return FULL_BUILD_PATH;
}

function resolverThatFindsBoth(specifier: string): string {
  return specifier === VUE_RUNTIME_ENTRY ? "/app/node_modules/vue/dist/vue.runtime.esm-bundler.js" : FULL_BUILD_PATH;
}

describe("the island Vue runtime entry", () => {
  it("takes the runtime-only build when the subpath resolves", () => {
    expect(resolveVueRuntimeEntry(resolverThatFindsBoth)).toEqual({
      entry: "/app/node_modules/vue/dist/vue.runtime.esm-bundler.js",
      fellBack: false,
    });
  });

  it("falls back to the full build and reports that it did", () => {
    expect(resolveVueRuntimeEntry(resolverThatMissesSubpath)).toEqual({ entry: FULL_BUILD_PATH, fellBack: true });
  });

  it("warns once per build, naming the entry it wanted and the one it used", () => {
    resetVueRuntimeFallbackWarning();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(vueRuntimeEntry(resolverThatMissesSubpath)).toBe(FULL_BUILD_PATH);
      expect(vueRuntimeEntry(resolverThatMissesSubpath)).toBe(FULL_BUILD_PATH);
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0][0]);
      expect(message).toContain(VUE_RUNTIME_ENTRY);
      expect(message).toContain(FULL_BUILD_PATH);
      expect(message).toContain("template compiler");
    } finally {
      warn.mockRestore();
      resetVueRuntimeFallbackWarning();
    }
  });

  it("warns again in the next build", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vueRuntimeEntry(resolverThatMissesSubpath);
      resetVueRuntimeFallbackWarning();
      vueRuntimeEntry(resolverThatMissesSubpath);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
      resetVueRuntimeFallbackWarning();
    }
  });

  it("says nothing when the subpath resolves", () => {
    resetVueRuntimeFallbackWarning();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      vueRuntimeEntry(resolverThatFindsBoth);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
    expect(VUE_FULL_ENTRY).toBe("vue");
  });
});
