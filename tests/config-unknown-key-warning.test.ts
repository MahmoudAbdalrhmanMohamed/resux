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

it("names the module that owns a key the project did not list", () => {
  const warn = capture();
  // A documented key whose module is missing from `modules`: the fix is the module entry, not the key.
  resolveResuxConfig({ aeo: { report: true } });
  expect(warn.text()).toContain(
    '[resux] Warning: "aeo" is the config key of the "resuxjs/aeo" module, and that module is not listed in "modules".',
  );
  expect(warn.text()).toContain('Add "resuxjs/aeo" to "modules"');
});

it("points an unrecognised key at the module entry rather than only at the key", () => {
  const warn = capture();
  resolveResuxConfig({ notARealKey: {} });
  expect(warn.text()).toContain(
    '[resux] Warning: "notARealKey" is not a recognised Resux config key.',
  );
  expect(warn.text()).toContain("add the module that provides it to \"modules\"");
});

it("does not mistake an inherited object property for a module key", () => {
  const warn = capture();
  resolveResuxConfig({ constructor: true });
  expect(warn.text()).toContain('"constructor" is not a recognised Resux config key.');
});
