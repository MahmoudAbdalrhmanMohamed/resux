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

it("names the halal file when a policy key is set in the main config", () => {
  // "Not a recognised key" left the reader nowhere to go: one project put halalAI here, the scan ran on the defaults,
  // and the runtime settings it set did nothing. The warning names the file that is read.
  const warn = capture();
  resolveResuxConfig({ halalAI: { runtimeScanMaxCharacters: 2_000_000 } });
  expect(warn.text()).toContain('[resux] Warning: "halalAI" is read from resux.halal.config.ts, not from this config.');
  expect(warn.text()).toContain("move it there");
  expect(warn.text()).not.toContain("is not a recognised Resux config key");
});

it("says the same for projectType, which lives in that file too", () => {
  const warn = capture();
  resolveResuxConfig({ projectType: "ecommerce" });
  expect(warn.text()).toContain('"projectType" is read from resux.halal.config.ts');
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
