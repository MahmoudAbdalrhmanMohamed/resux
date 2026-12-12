import { describe, expect, it } from "vitest";
import { resolveResuxConfig } from "../src/core/config.js";

// The framework warned its own users about its own config keys: a project that copied the halal guide's
// `halalAI: { ... }` and `projectType: 'education'` into resux.config.ts got
//   [resux] Warning: "halalAI" is not a recognised Resux config key.
// for both, on the shipped 1.11.1 package, while the compiler read them. A key the framework reads is a key the
// warning must not fire on, and a near-miss typo must still be named.
function warningsFor(config: Record<string, unknown>): string[] {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (message?: unknown) => {
    warnings.push(String(message));
  };
  try {
    resolveResuxConfig(config);
  } finally {
    console.warn = original;
  }
  return warnings;
}

describe("the unknown config key warning", () => {
  it("says nothing about the keys the framework reads itself", () => {
    expect(warningsFor({ halalAI: { runtimeScan: true } })).toEqual([]);
    expect(warningsFor({ projectType: "education" })).toEqual([]);
  });

  it("says nothing about a top-level image block, and makes it reach the client", () => {
    // The media guide documents `image: { provider, quality, format, ... }` at the top level, and the client runtime
    // reads those settings from `runtimeConfig.public.image`. The block was a silent no-op: it warned, and the client
    // kept every default.
    expect(warningsFor({ image: { provider: "resux", quality: 82 } })).toEqual([]);
    const resolved = resolveResuxConfig({ image: { provider: "resux", quality: 82 } });
    expect((resolved.runtimeConfig as { public?: { image?: unknown } })?.public?.image).toEqual({ provider: "resux", quality: 82 });
  });

  it("keeps an explicit public image config over the top-level block", () => {
    const resolved = resolveResuxConfig({
      image: { quality: 82 },
      runtimeConfig: { public: { image: { quality: 60 }, appName: "app" } },
    });
    const publicConfig = (resolved.runtimeConfig as { public?: { image?: unknown; appName?: string } })?.public;
    expect(publicConfig?.image).toEqual({ quality: 60 });
    expect(publicConfig?.appName).toBe("app");
  });

  it("says nothing about the keys the guide puts in a config block", () => {
    for (const key of ["app", "css", "deploy", "i18n", "modules", "packages", "routeRules", "router", "runtimeConfig", "snapshot"]) {
      expect(warningsFor({ [key]: {} }), key).toEqual([]);
    }
  });

  it("still names a key that is not one, and suggests the near miss", () => {
    const warnings = warningsFor({ halalAi: {} });
    expect(warnings.join("\n")).toContain('"halalAi"');
    expect(warnings.join("\n")).toContain('Did you mean "halalAI"');
  });
});
