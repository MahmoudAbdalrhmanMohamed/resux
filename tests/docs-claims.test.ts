import { describe, expect, it } from "vitest";
import { collectClaimMismatches, sentenceAround } from "../scripts/lib/docs-claims.mjs";

// The docs-number check reads the numbers README states and compares them with one build. On 28 Dec 2026 four of them
// had gone stale, and each run of the check reported one - so finding four took four builds. These tests pin the
// property that made that expensive: one pass reports every problem it finds.

const claims = [
  { label: "the right one", phrase: /runtime ([\d,]+) B/, number: null, key: "runtimeRaw" },
  { label: "stale gzip", phrase: /gzipped ([\d,]+) B/, number: null, key: "runtimeGzip" },
  { label: "stale headroom", phrase: /leaves ([\d,]+) B of headroom/, number: null, key: "headroom" },
  { label: "a sentence that moved", phrase: /states ([\d,]+) B somewhere/, number: null, key: "runtimeRaw" },
];

const readme = "A default template build writes a runtime 187,034 B chunk. It is gzipped 58,782 B and leaves 326 B of headroom.";
const measured = { runtimeRaw: 187034, runtimeGzip: 58704, headroom: 27 };

describe("docs claims", () => {
  it("reports every problem in one pass instead of the first", () => {
    const { checked, problems } = collectClaimMismatches({ claims, readme, measured });
    expect(checked).toBe(1);
    expect(problems.map((problem) => problem.label)).toEqual(["stale gzip", "stale headroom", "a sentence that moved"]);
    expect(problems.map((problem) => problem.kind)).toEqual(["mismatch", "mismatch", "missing"]);
  });

  it("carries both numbers and where the measurement came from", () => {
    const { problems } = collectClaimMismatches({ claims, readme, measured, sourceOf: () => "the built chunk" });
    const [gzip] = problems;
    expect(gzip.stated).toBe(58782);
    expect(gzip.actual).toBe(58704);
    expect(gzip.source).toBe("the built chunk");
  });

  it("passes when every number matches, and counts what it checked", () => {
    const { checked, problems } = collectClaimMismatches({
      claims: [claims[0], { label: "gzip", phrase: /gzipped ([\d,]+) B/, number: null, key: "runtimeGzip" }],
      readme: "a runtime 187,034 B chunk, gzipped 58,704 B",
      measured,
    });
    expect(problems).toEqual([]);
    expect(checked).toBe(2);
  });

  it("names the sentence a claim sits in", () => {
    expect(sentenceAround(readme, /gzipped ([\d,]+) B/)).toContain("gzipped 58,782 B");
  });
});

describe("a claim that names a document", () => {
  it("is checked against that document, not against the README", () => {
    const claims = [{ label: "docs figure", file: "docs/a.md", phrase: /says (\d+) B/, number: null, key: "size" }];
    const result = collectClaimMismatches({
      claims,
      readme: "the readme says 9 B",
      documents: { "docs/a.md": "the docs says 9 B" },
      measured: { size: 9 },
    });
    expect(result.checked).toBe(1);
    expect(result.problems).toEqual([]);
  });

  // Falling back to the README would let a claim pass while checking the wrong file: the failure mode this check exists
  // to prevent, one level up.
  it("reports a claim whose document this run did not read instead of falling back to the README", () => {
    const claims = [{ label: "docs figure", file: "docs/missing.md", phrase: /says (\d+) B/, number: null, key: "size" }];
    const result = collectClaimMismatches({
      claims,
      readme: "the readme says 9 B",
      documents: {},
      measured: { size: 9 },
    });
    expect(result.checked).toBe(0);
    expect(result.problems).toEqual([
      { kind: "missing-file", label: "docs figure", file: "docs/missing.md", phraseText: String(claims[0].phrase) },
    ]);
  });
});
