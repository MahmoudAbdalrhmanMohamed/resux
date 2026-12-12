import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validatePolicyConfig } from "../src/halal-core/config.js";
import { createHalalResponseScanner } from "../src/halal-core/runtime/responseScan.js";

// `halalAI.runtimeScan: false` may stay, because a project can run the scan somewhere else. What it may not do is hand
// back a clean verdict: a response nobody read is unscanned, not halal, and both the build and the runtime have to say
// so rather than say nothing.
const warnings = (): string[] => vi.mocked(console.warn).mock.calls.map((call) => call.join(" "));

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("turning runtime scanning off", () => {
  it("is a verdict of unscanned, never a clean one", async () => {
    const scanner = createHalalResponseScanner({ appRoot: os.tmpdir(), policy: { halalAI: { runtimeScan: false } } });
    const verdict = await scanner.scanResponse({ kind: "html", route: "/", body: "<main>online casino jackpot</main>" });
    expect(verdict.outcome).toBe("unscanned");
    expect(verdict.decision).toBeNull();
    // The distinction that matters: this is not the verdict a scanned clean body gets.
    const clean = await createHalalResponseScanner({ appRoot: os.tmpdir(), policy: {} })
      .scanResponse({ kind: "html", route: "/", body: "<main>a quiet page</main>" });
    expect(clean.outcome).toBe("allow");
  });

  it("warns at build time, naming what is no longer checked", () => {
    validatePolicyConfig({ projectName: "Unscanned", halalAI: { runtimeScan: false } });
    const text = warnings().join("\n");
    expect(text).toContain("runtimeScan is false");
    expect(text).toContain("not scanned at runtime");
    expect(text).toContain("unscanned");
  });

  it("says nothing when the flag is left alone", () => {
    validatePolicyConfig({ projectName: "Scanned" });
    expect(warnings().join("\n")).not.toContain("runtimeScan");
  });
});
