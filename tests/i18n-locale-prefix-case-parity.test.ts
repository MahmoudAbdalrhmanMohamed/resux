import { describe, expect, it } from "vitest";
import { buildLocalePath, normalizeI18nRuntimeConfig } from "../src/i18n/shared.js";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The path rules exist twice: buildLocalePath in src/i18n/shared.ts, and a copy inside the client runtime source that
// answers useI18n().localePath in the browser. They have to build the same URL for the same call, or the SSR HTML
// carries one link and hydration replaces it with another.
//
// They did not, for one shape: an uppercase locale prefix. The client lowercases the path segment before matching it
// (part-03.ts), the server compared the raw segment (resolveLocaleByCode), so "/EN/about" under prefix_except_default
// was "/en/about" in the browser and "/en/EN/about" on the server - a path the site does not serve. Configured codes
// are lowercased before either side sees them (src/i18n/index.ts and part-03.ts), so the config side was never the
// problem; only the segment was.
//
// This compares the two implementations directly over the documented strategies, with the case inputs that found it.

const INPUTS = [
  "/",
  "/about",
  "about",
  "/about/",
  "//about",
  "///x",
  "/a#b#c",
  "/a?x=1",
  "/a?x=1#y",
  "/en/about",
  "/ar/about",
  "/en",
  "/ar/",
  "/EN/about",
  "/PT-BR/about",
  "/AR/AR/about",
  "/En/About",
  "/about/EN",
  "",
];

const STRATEGIES = ["prefix", "prefix_except_default", "no_prefix"] as const;
const TARGETS = ["en", "ar"];

function config(strategy: (typeof STRATEGIES)[number]) {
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

describe("the client and the server build the same locale path", () => {
  it("agrees on every input, strategy and target locale, including an uppercase prefix", async () => {
    const cases: Array<{ strategy: (typeof STRATEGIES)[number]; input: string; target: string; server: string }> = [];
    for (const strategy of STRATEGIES) {
      const resolved = config(strategy);
      for (const input of INPUTS) {
        for (const target of TARGETS) {
          cases.push({ strategy, input, target, server: buildLocalePath(input, target, resolved) });
        }
      }
    }

    const probe = await runClientEngineProbe(`
      const strategies = ${JSON.stringify(STRATEGIES)};
      const configs = ${JSON.stringify(Object.fromEntries(STRATEGIES.map((s) => [s, config(s)])))};
      const cases = ${JSON.stringify(cases)};
      for (const item of cases) {
        const client = buildClientLocalePath(item.input, item.target, configs[item.strategy]);
        t(item.strategy + " " + JSON.stringify(item.input) + " -> " + item.target, client === item.server, "client " + client + " vs server " + item.server);
      }
    `);
    expectAllPass(probe);
    expect(probe.length).toBe(cases.length);
  });

  it("pins the three inputs that used to disagree", () => {
    const resolved = config("prefix_except_default");
    for (const input of ["/EN/about", "/AR/AR/about", "/PT-BR/about"]) expect(INPUTS, input).toContain(input);
    // An uppercase spelling of a configured code is that locale: it strips for the default target and becomes the
    // target's own prefix otherwise. Before the fix the server answered "/en/EN/about" - the prefix stacked, because
    // the raw segment never matched a lowercased code.
    expect(buildLocalePath("/EN/about", "en", resolved)).toBe("/about");
    expect(buildLocalePath("/EN/about", "ar", resolved)).toBe("/ar/about");
    // One prefix is consumed and the second stays a literal segment, which is what the client does with it too.
    expect(buildLocalePath("/AR/AR/about", "en", resolved)).toBe("/AR/about");
    // pt-BR is not a configured code here, so the segment is not a locale on either side and the path is left alone
    // rather than half-recognised.
    expect(buildLocalePath("/PT-BR/about", "en", resolved)).toBe("/PT-BR/about");
  });
});
