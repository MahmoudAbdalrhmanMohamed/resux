import { describe, expect, it } from "vitest";
import fontsModule, { DEFAULT_FONT_STRATEGY } from "../src/fonts/index.js";
import { createMockResux } from "./helpers/fonts-fixtures.js";

// The default loading strategy used to be written twice: once in the module defaults a project inherits and once as the
// fallback in the family reader. Flipping only the module default changed nothing observable and no test noticed,
// because the reader answered from its own literal. One constant now feeds both, and this pins them together: if they
// ever disagree again, one of these assertions fails.

describe("fonts: the default strategy has one home", () => {
  it("resolves a family with no strategy to DEFAULT_FONT_STRATEGY", () => {
    const { runtimeConfigs, resux } = createMockResux();
    fontsModule.setup({ google: [{ name: "Inter", weights: [400] }] } as never, resux as never);
    expect(runtimeConfigs[0].public.fonts.familyConfigs[0].strategy).toBe(DEFAULT_FONT_STRATEGY);
  });

  it("declares the same value as the module default a project inherits", () => {
    const defaults = (fontsModule as { defaults?: { strategy?: string } }).defaults;
    expect(defaults?.strategy).toBe(DEFAULT_FONT_STRATEGY);
  });

  it("keeps the documented value", () => {
    expect(DEFAULT_FONT_STRATEGY).toBe("preload");
  });
});
