import { describe, expect, it } from "vitest";
import { resolveResuxConfig } from "../src/core/config.ts";

/**
 * `builder` and `serverBuilder` select a pipeline, and Resux supports one of each. A value that selects nothing used to
 * be accepted and then ignored, so a project could set a builder it did not get; it is refused now.
 */
describe("builder and serverBuilder config", () => {
  it("keeps the supported values", () => {
    const resolved = resolveResuxConfig({ builder: "vite", serverBuilder: "nitro" });
    expect(resolved.builder).toBe("vite");
    expect(resolved.serverBuilder).toBe("nitro");
  });

  it("defaults both when they are absent", () => {
    const resolved = resolveResuxConfig({});
    expect(resolved.builder).toBe("vite");
    expect(resolved.serverBuilder).toBe("nitro");
  });

  it("refuses a builder Resux does not have", () => {
    expect(() => resolveResuxConfig({ builder: "webpack" }))
      .toThrow('[resux] Unsupported builder "webpack". Resux supports "vite".');
  });

  it("refuses a serverBuilder Resux does not have", () => {
    expect(() => resolveResuxConfig({ serverBuilder: "express" }))
      .toThrow('[resux] Unsupported serverBuilder "express". Resux supports "nitro".');
  });
});
