import { afterEach, expect, it, vi } from "vitest";
import { resolveResuxConfig } from "../src/core/config.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

function capture(): { text: () => string } {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  return { text: () => warn.mock.calls.map((call) => String(call[0])).join("\n") };
}

it("names the likely intended key when a key is one edit away", () => {
  const warn = capture();
  resolveResuxConfig({ packags: { lazy: true } });
  expect(warn.text()).toContain('[resux] Warning: Unknown config key "packags". Did you mean "packages"?');
});

it("says a key is not recognised when there is no near miss", () => {
  const warn = capture();
  resolveResuxConfig({ totallyMadeUp: true });
  expect(warn.text()).toContain(
    '[resux] Warning: "totallyMadeUp" is not a recognised Resux config key.',
  );
});

it("says nothing about a halal policy set in the main config", () => {
  // The framework reads both keys from here: `loadProjectPolicy` merges them from the main config into the policy and
  // the build folds that policy into the config it ships (see halal-policy-in-main-config.test.ts, which builds a
  // project and reads the shipped config). A warning that called this a dead end was telling a working project it was
  // broken, so neither key is unknown and neither gets a warning.
  const warn = capture();
  resolveResuxConfig({ halalAI: { runtimeScanMaxCharacters: 2_000_000 } });
  resolveResuxConfig({ projectType: "ecommerce" });
  expect(warn.text()).not.toContain("[resux] Warning:");
});

it("stays quiet for the keys the framework reads", () => {
  const warn = capture();
  resolveResuxConfig({
    app: { head: { title: "x" } },
    css: ["/a.css"],
    i18n: {},
    modules: [],
    packages: {},
    routeRules: {},
    runtimeConfig: {},
    video: {},
    deploy: {},
    builder: "vite",
    serverBuilder: "nitro",
    buildDir: ".resux",
    compatibilityDate: "2026-05-20",
    halalAI: { runtimeScanMaxCharacters: 2_000_000 },
    projectType: "ecommerce",
  });
  expect(warn.text()).not.toContain("[resux] Warning:");
});

it("warns once for the same key rather than on every resolve", () => {
  const warn = capture();
  // A key only this test uses, because the warning is remembered for the life of the process.
  resolveResuxConfig({ routeRulez: {} });
  resolveResuxConfig({ routeRulez: {} });
  expect(warn.text().match(/Unknown config key "routeRulez"/g)).toHaveLength(1);
});
