import { describe, expect, it } from "vitest";
import { expectAllPass, runClientEngineProbe } from "./helpers/client-engine-probe.js";

// The probe harness reports a failure list, so a probe that runs no assertions at all produces an empty list and used
// to pass: the file stayed green while the behaviour it names was untested, which is the shape of a test that cannot
// fail. These two cases pin both directions of the harness.

describe("client engine probe harness", () => {
  it("fails when the probe body asserts nothing", async () => {
    const results = await runClientEngineProbe("");
    expect(results).toEqual([]);
    expect(() => expectAllPass(results)).toThrow(/ran no assertions/);
  });

  it("passes a probe whose assertions all hold", async () => {
    const results = await runClientEngineProbe('t("a passing assertion", 1 === 1, "1");');
    expect(results.length).toBe(1);
    expect(() => expectAllPass(results)).not.toThrow();
  });
});
