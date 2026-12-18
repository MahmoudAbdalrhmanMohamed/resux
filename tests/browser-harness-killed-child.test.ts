import { describe, expect, it } from "vitest";
import { killedSentence, setupFailureDetail } from "../scripts/browser-harness.mjs";

// A child that never returned normally used to be reported as a setup failure whose only detail was the captured
// output: for a build killed by the runner that output ends mid-sentence, so the harness knew the build had died and
// told the reader nothing about why. The three cases below are the whole contract: a real non-zero exit reports
// exactly what it always did, a killed child says it was killed and how long it ran, and the captured output is never
// dropped either way.

const result = (overrides: Record<string, unknown>) => ({
  status: 0,
  signal: null,
  stdout: "",
  stderr: "",
  ...overrides,
});

describe("how a browser-harness setup step reports a child that did not finish", () => {
  it("keeps a genuine non-zero exit exactly as it was: the output and nothing added", () => {
    const detail = setupFailureDetail(
      "resux build",
      result({ status: 1, stdout: "built 8 routes\n", stderr: "Error: bad config\n" }),
      1234,
    );

    expect(detail).toBe("built 8 routes\nError: bad config\n");
    expect(killedSentence("resux build", null, 1234)).toBeNull();
  });

  it("says a killed child was killed, which signal, and how long it ran, above the output it captured", () => {
    const detail = setupFailureDetail(
      "resux build",
      result({ status: null, signal: "SIGKILL", stdout: "[success] Nitro Server built\n" }),
      282_600,
    );

    expect(detail).toContain("was killed by SIGKILL after 282.6s");
    expect(detail).toContain("did not fail on its own");
    // The log is still the evidence: the sentence explains why it stops, it does not replace it.
    expect(detail).toContain("[success] Nitro Server built");
    expect(detail.indexOf("was killed")).toBeLessThan(detail.indexOf("[success] Nitro Server built"));
  });

  it("names whatever signal stopped it, not only SIGKILL", () => {
    expect(killedSentence("npm pack", "SIGTERM", 500)).toContain("killed by SIGTERM after 0.5s");
  });
});
