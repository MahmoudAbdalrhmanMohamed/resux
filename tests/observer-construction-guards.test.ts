import { transform } from "esbuild";
import { describe, expect, it } from "vitest";
import { scheduleBrowserEnhancement } from "../src/runtime/core.js";
import { getClientRuntimeMediaSource } from "../src/runtime/index.js";

// Two observer constructions that can throw, both covered by the same rule: a browser that refuses the options an
// element or an app carries must not take the page down with it, and must not leave the work waiting for an event that
// will never arrive.

describe("a production media chunk carries no dev-only warning", () => {
  it("folds the dev guard so the minifier drops the branch and its message", async () => {
    const production = getClientRuntimeMediaSource({ dev: false });
    // The declaration stays - the file still reads with its condition in place - and the call is folded to false.
    expect(production.split("isMediaDevMode()").length - 1).toBe(1);
    const minifiedProduction = (await transform(production, { minify: true, loader: "js" })).code;
    expect(minifiedProduction).not.toContain("the browser refused");

    // The development source keeps both, so the message is there for the person who can fix the typo.
    const development = getClientRuntimeMediaSource({ dev: true });
    expect(development).toContain("isMediaDevMode()");
    const minifiedDevelopment = (await transform(development, { minify: true, loader: "js" })).code;
    expect(minifiedDevelopment).toContain("the browser refused");
  });
});

describe("an enhancement whose observer options are refused", () => {
  it("runs now instead of throwing out of the scheduler", async () => {
    const target = { addEventListener() {}, removeEventListener() {} } as unknown as Element;
    const original = globalThis.IntersectionObserver;
    class RefusingObserver {
      constructor(_callback: unknown, options?: { rootMargin?: string }) {
        if (String(options?.rootMargin ?? "").includes("600")) {
          throw new TypeError("rootMargin is not in a valid format");
        }
      }
      observe() {}
      disconnect() {}
    }
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = RefusingObserver;
    try {
      let activated = 0;
      const scheduled = scheduleBrowserEnhancement(target, () => {
        activated += 1;
      }, { trigger: "visible", intersectionObserver: { rootMargin: "600" } as IntersectionObserverInit });
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(activated).toBe(1);
      scheduled.dispose();
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = original;
    }
  });
});

describe("an app whose observer options are refused hears about it once", () => {
  it("warns once per refused option set", async () => {
    const target = { addEventListener() {}, removeEventListener() {} } as unknown as Element;
    const original = globalThis.IntersectionObserver;
    const originalWarn = console.warn;
    const warnings: string[] = [];
    console.warn = (message: string) => warnings.push(String(message));
    class RefusingObserver {
      constructor(_callback: unknown, options?: { rootMargin?: string }) {
        if (String(options?.rootMargin ?? "").includes("999")) {
          throw new TypeError("rootMargin is not in a valid format");
        }
      }
      observe() {}
      disconnect() {}
    }
    (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = RefusingObserver;
    try {
      const scheduled = [0, 1, 2].map(() => scheduleBrowserEnhancement(target, () => {}, {
        trigger: "visible",
        intersectionObserver: { rootMargin: "999" } as IntersectionObserverInit,
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      for (const entry of scheduled) entry.dispose();
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("refused the intersectionObserver options");
      expect(warnings[0]).toContain("999");
    } finally {
      (globalThis as { IntersectionObserver?: unknown }).IntersectionObserver = original;
      console.warn = originalWarn;
    }
  });
});
