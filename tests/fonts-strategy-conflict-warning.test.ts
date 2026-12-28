import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fontsModule from "../src/fonts/index.js";
import { createMockResux } from "./helpers/fonts-fixtures.js";

type WarnSpy = ReturnType<typeof vi.spyOn>;

function conflictWarnings(spy: WarnSpy): string[] {
  return spy.mock.calls
    .map((call: unknown[]) => String(call[0]))
    .filter((line: string) => line.includes("sets both strategy"));
}

describe("fonts strategy conflict warning", () => {
  let warn: WarnSpy;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    warn.mockRestore();
  });

  it("names both keys and deferUntilPageLoad as the winner when it is true", () => {
    const { resux } = createMockResux();
    fontsModule.setup(
      {
        families: [
          { name: "Inter", provider: "google", weights: [400], strategy: "preload", deferUntilPageLoad: true },
        ],
      },
      resux as any,
    );

    const warnings = conflictWarnings(warn);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('fonts.families["Inter"]');
    expect(warnings[0]).toContain('strategy ("preload")');
    expect(warnings[0]).toContain("deferUntilPageLoad (true)");
    expect(warnings[0]).toContain("deferUntilPageLoad wins");
    expect(warnings[0]).toContain('loads as "lazy"');
  });

  it("names strategy as the winner when deferUntilPageLoad is false", () => {
    const { resux } = createMockResux();
    fontsModule.setup(
      {
        families: [
          { name: "Alexandria", provider: "google", weights: [400], strategy: "lazy", deferUntilPageLoad: false },
        ],
      },
      resux as any,
    );

    const warnings = conflictWarnings(warn);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('fonts.families["Alexandria"]');
    expect(warnings[0]).toContain('strategy ("lazy")');
    expect(warnings[0]).toContain("deferUntilPageLoad (false)");
    expect(warnings[0]).toContain("strategy wins");
    expect(warnings[0]).toContain('loads as "lazy"');
  });

  it("stays silent when a family sets only one of the two keys", () => {
    const { resux } = createMockResux();
    fontsModule.setup(
      {
        families: [
          { name: "Inter", provider: "google", weights: [400], strategy: "preload" },
          { name: "Alexandria", provider: "google", weights: [400], deferUntilPageLoad: true },
        ],
      },
      resux as any,
    );

    expect(conflictWarnings(warn)).toHaveLength(0);
  });

  it("warns when a family's strategy beats the module-level deferUntilPageLoad", () => {
    const { resux } = createMockResux();
    fontsModule.setup(
      {
        deferUntilPageLoad: true,
        families: [
          { name: "Inter", provider: "google", weights: [400], strategy: "preload" },
        ],
      },
      resux as any,
    );

    const warnings = warn.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((line: string) => line.includes("fonts.deferUntilPageLoad"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("fonts.deferUntilPageLoad (true) is ignored");
    expect(warnings[0]).toContain('fonts.families["Inter"]');
    expect(warnings[0]).toContain('strategy ("preload")');
    expect(warnings[0]).toContain('loads as "preload"');
  });

  it("stays silent when the module-level deferUntilPageLoad has no family strategy to beat", () => {
    const { resux } = createMockResux();
    fontsModule.setup(
      {
        deferUntilPageLoad: true,
        families: [{ name: "InterDisplay", provider: "google", weights: [400] }],
      },
      resux as any,
    );

    expect(warn.mock.calls.map((call: unknown[]) => String(call[0]))
      .filter((line: string) => line.includes("fonts.deferUntilPageLoad"))).toHaveLength(0);
  });

  it("warns once per family and conflict, not once per build call", () => {
    const family = { name: "InterDisplay", provider: "google" as const, weights: [400] as const, strategy: "preload" as const, deferUntilPageLoad: true };
    const first = createMockResux();
    fontsModule.setup({ families: [family as any] }, first.resux as any);
    const second = createMockResux();
    fontsModule.setup({ families: [family as any] }, second.resux as any);

    expect(conflictWarnings(warn)).toHaveLength(1);
  });
});
