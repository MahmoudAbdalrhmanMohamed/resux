import { describe, expect, it } from "vitest";
import { buildLocalePath, normalizeI18nRuntimeConfig } from "../src/i18n/shared.js";

// docs/reference/i18n.md documents localePath() and switchLocalePath() as building the same path under another
// locale: it strips a configured prefix that is already there, applies the strategy, and puts the query and hash back.
// No test named either function, so these read the shared implementation both the module and the server render use,
// under each documented strategy.

type Strategy = "prefix" | "prefix_except_default" | "no_prefix";

function config(strategy: Strategy) {
  return normalizeI18nRuntimeConfig({
    defaultLocale: "en",
    fallbackLocale: "en",
    strategy,
    locales: [
      { code: "en", name: "English", dir: "ltr" },
      { code: "ar", name: "العربية", dir: "rtl" },
    ],
    messages: { en: {}, ar: {} },
  })!;
}

describe("i18n locale paths follow the documented strategy", () => {
  it("keeps the query and hash while adding the target prefix", () => {
    expect(buildLocalePath("/products/42?tab=reviews#top", "ar", config("prefix_except_default")))
      .toBe("/ar/products/42?tab=reviews#top");
  });

  it("does not stack a prefix that is already there", () => {
    const c = config("prefix_except_default");
    expect(buildLocalePath("/ar/about", "ar", c)).toBe("/ar/about");
    expect(buildLocalePath("/ar/about", "en", c)).toBe("/about");
  });

  it("leaves the default locale unprefixed under prefix_except_default", () => {
    expect(buildLocalePath("/about", "en", config("prefix_except_default"))).toBe("/about");
    expect(buildLocalePath("/", "en", config("prefix_except_default"))).toBe("/");
  });

  it("prefixes every locale under prefix, the default included", () => {
    const c = config("prefix");
    expect(buildLocalePath("/about", "en", c)).toBe("/en/about");
    expect(buildLocalePath("/", "ar", c)).toBe("/ar");
    expect(buildLocalePath("/ar/about", "en", c)).toBe("/en/about");
  });

  it("leaves the pathname alone under no_prefix", () => {
    expect(buildLocalePath("/about", "ar", config("no_prefix"))).toBe("/about");
  });

  it("ignores a locale code it does not configure instead of building an unsupported path", () => {
    expect(buildLocalePath("/about", "zz", config("prefix_except_default"))).toBe("/about");
    expect(buildLocalePath("/about", "zz", config("prefix"))).toBe("/en/about");
  });
});
