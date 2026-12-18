import { expect, it } from "vitest";
import { incompleteRegexMeasurement, measureAtSize } from "../scripts/check-runtime-regexes.mjs";

it.each([
  [{ error: "worker could not parse the pattern", rows: [] }, /could not parse/],
  [{ timedOut: true, hangingSmall: null, rows: [] }, /inconclusive/],
  [{ timedOut: true, hangingSmall: 150, rows: [] }, /inconclusive/],
  [{ rows: [{ tooSlow: true, label: "large", reason: "larger input not attempted" }] }, /not attempted/],
  [{ rows: [] }, /no measurements/],
])("treats an unchecked pattern as incomplete: %j", (measurement, reason) => {
  expect(incompleteRegexMeasurement(measurement)).toMatch(reason);
});

it("does not treat a checked pass or a proved failure as incomplete", () => {
  expect(incompleteRegexMeasurement({ rows: [{ verdict: "pass" }] })).toBeUndefined();
  expect(incompleteRegexMeasurement({ rows: [{ verdict: "fail" }, { tooSlow: true }] })).toBeUndefined();
  expect(incompleteRegexMeasurement({ timedOut: true, hangingSmall: 2, rows: [] })).toBeUndefined();
});

it("reports a real worker parse failure instead of losing it as a timeout", async () => {
  const outcome = await measureAtSize({ body: "[", flags: "" }, { small: 10, large: 100 });
  expect(outcome.error).toContain("not a valid regex");
  expect(incompleteRegexMeasurement(outcome)).toContain("not measurable");
});
