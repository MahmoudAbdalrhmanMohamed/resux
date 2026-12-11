import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Two holes in the regex guard, both found by trying to make it fail:
//
// 1. It read only the two client sources, so every pattern in the server runtime was covered by the static
//    step alone. A trailing-anchor pattern there was measured by nobody.
// 2. The dynamic sweep's failing run used "x" as the suffix for every run character, so a run of x's against
//    /x+$/ matched at position 0 and the quadratic case was measured as linear and passed.
//
// Both are checked here rather than by running the script: it needs a completed build and takes seconds, and
// what has to stay true is that the guard reads the server runtime and that its failing run cannot be absorbed
// by the run itself. The behavioural proof for both was run by hand and is in the pull request.
const repoRoot = path.resolve(__dirname, "..");
const guard = readFileSync(path.join(repoRoot, "scripts/check-runtime-regexes.mjs"), "utf8");
const worker = readFileSync(path.join(repoRoot, "scripts/runtime-regex-worker.mjs"), "utf8");

describe("runtime regex guard coverage", () => {
  it("sweeps the server runtime, not only the client sources", () => {
    expect(guard).toContain('label: "server-runtime"');
    expect(guard).toContain('path.join(repoRoot, "dist", "runtime", "index.js")');
  });

  it("uses a failing suffix the run character cannot absorb", () => {
    expect(worker).toContain('const suffix = character === "x" ? "y" : "x";');
    expect(worker).toContain("character.repeat(n) + suffix");
    // The shape that made the trailing-anchor class pass: a run of x's followed by x.
    expect(worker).not.toContain('push(`${character}-run-fail`, (n) => character.repeat(n) + "x")');
  });
});
