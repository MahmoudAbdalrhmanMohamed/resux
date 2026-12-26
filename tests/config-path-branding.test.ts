import { describe, expect, it } from "vitest";
import {
  normalizeResuxGeneratedPath,
  resolveResuxConfig,
} from "../src/core/config.js";

describe("Resux generated path branding", () => {
  it("rewrites Nuxt build and client asset segments to Resux names", () => {
    expect(
      normalizeResuxGeneratedPath(
        ".nuxt/dist/client/_nuxt/client-enhancements.mjs",
      ),
    ).toBe(".resux/dist/client/__resux/client-enhancements.mjs");

    expect(
      normalizeResuxGeneratedPath(
        "C:\\project\\.nuxt\\dist\\client\\_nuxt\\client-enhancements.mjs",
      ),
    ).toBe(
      "C:\\project\\.resux\\dist\\client\\__resux\\client-enhancements.mjs",
    );
  });

  it("uses .resux when a migrated config still specifies .nuxt", () => {
    expect(resolveResuxConfig({ buildDir: ".nuxt" }).buildDir).toBe(".resux");
  });

  it("preserves custom paths that do not use Nuxt-owned segments", () => {
    expect(resolveResuxConfig({ buildDir: ".cache/resux" }).buildDir).toBe(
      ".cache/resux",
    );
    expect(
      normalizeResuxGeneratedPath(
        ".resux/dist/client/__resux/client-enhancements.mjs",
      ),
    ).toBe(".resux/dist/client/__resux/client-enhancements.mjs");
  });

  it("accepts real compatibility dates and rejects impossible calendar dates", () => {
    // A real leap day is a date and reaches Nitro unchanged.
    expect(resolveResuxConfig({ compatibilityDate: "2028-02-29" }).compatibilityDate).toBe(
      "2028-02-29",
    );
    // An impossible date is a mistake in the project's config, not an unset field: it is refused with the value named,
    // where it used to be replaced by the framework default and the project's choice silently dropped.
    for (const value of ["2026-02-29", "2026-13-01", "2026-00-10"]) {
      expect(() => resolveResuxConfig({ compatibilityDate: value })).toThrow(
        `[resux] Unsupported compatibilityDate "${value}"`,
      );
    }
  });
});
