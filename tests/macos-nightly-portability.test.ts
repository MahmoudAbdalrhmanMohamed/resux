import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// macOS moved off the per-pull-request matrix on 2026-12-14 after four macos-15 jobs were cancelled with zero steps
// recorded - no runner was ever assigned - and each one cost a pull request a full matrix re-run before it could merge.
// The coverage did not go away with the queue cost: the nightly runs the same steps on the same runner, opens an issue
// when it fails, and gates a release. These hold all three, because a nightly that quietly stops covering macOS, or a
// gate that quietly stops gating, is worse than the per-pull-request job it replaced.
const repoRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file: string) => readFileSync(path.join(repoRoot, file), "utf8").split(/\r?\n/);

const ci = read(".github/workflows/ci.yml");
const nightly = read(".github/workflows/macos-portability.yml");
const publish = read(".github/workflows/npm-publish.yml");

/** The lines of the job whose header is `  <name>:` at the given indent, up to the next job. */
function jobBlock(lines: string[], name: string): string[] {
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) throw new Error(`no job named "${name}"`);
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^ {2}[A-Za-z0-9_-]+:$/.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end);
}

function stepNames(block: string[]): string[] {
  return block
    .map((line) => /^ {6}- name: (.+)$/.exec(line)?.[1]?.trim())
    .filter((name): name is string => Boolean(name));
}

describe("macOS portability runs nightly, not on every pull request", () => {
  it("no longer lists macos in the pull request portability matrix", () => {
    // Comments in that job explain why macOS left, so compare the configuration rather than the prose around it.
    const portability = jobBlock(ci, "portability")
      .filter((line) => !line.trim().startsWith("#"))
      .join("\n");
    expect(portability).toContain("windows-2025");
    expect(portability).not.toMatch(/macos/i);
  });

  it("runs the same steps on the same runner in the nightly", () => {
    const perPullRequest = stepNames(jobBlock(ci, "portability"));
    const scheduled = stepNames(jobBlock(nightly, "portability"));
    expect(scheduled).toEqual(expect.arrayContaining(perPullRequest));
    expect(scheduled).toContain("Verify generated starter");
    expect(jobBlock(nightly, "portability").join("\n")).toContain("runs-on: macos-15");
  });

  it("is scheduled, and can be run by hand", () => {
    const text = nightly.join("\n");
    expect(text).toMatch(/^\s+schedule:/m);
    expect(text).toMatch(/cron: "\d+ \d+ \* \* \*"/);
    expect(text).toMatch(/^\s+workflow_dispatch:/m);
  });

  it("opens an issue when the nightly fails, so a scheduled red is not silent", () => {
    const block = jobBlock(nightly, "portability").join("\n");
    expect(block).toMatch(/issues: write/);
    expect(block).toMatch(/if: failure\(\)/);
    expect(block).toContain("repos/${GITHUB_REPOSITORY}/issues");
  });
});

describe("a red nightly blocks a release", () => {
  it("runs the gate script before validating the release", () => {
    const validate = jobBlock(publish, "validate").join("\n");
    const gate = validate.indexOf("Require a recent green macOS portability run");
    const metadata = validate.indexOf("- name: Validate release metadata");
    expect(gate).toBeGreaterThan(-1);
    expect(metadata).toBeGreaterThan(gate);
    // The decision lives in a script so it can be driven with a payload and shown refusing; see macos-nightly-gate.
    expect(validate).toContain("node scripts/require-recent-macos-nightly.mjs");
    expect(validate).toContain("--window-days 7");
  });
});

describe("windows keeps the per-pull-request portability coverage macOS had", () => {
  it("runs every step the nightly runs, on every pull request", () => {
    const perPullRequest = stepNames(jobBlock(ci, "portability"));
    const nightlySteps = stepNames(jobBlock(nightly, "portability"));
    // The nightly may add steps of its own (the issue it opens), but nothing it runs may be missing from the pull
    // request path: moving macOS to a nightly must not take a platform out of the merge path.
    expect(perPullRequest).toEqual(expect.arrayContaining(["Install dependencies without lifecycle scripts", "Build framework", "Run framework tests", "Verify generated starter"]));
    expect(nightlySteps).toEqual(expect.arrayContaining(perPullRequest));
    expect(jobBlock(ci, "portability").join("\n")).toContain("runs-on: ${{ matrix.runner }}");
  });
});

// The gate is only worth what it can see. Reading the nightly's runs needs `actions: read` on the token, and a job that
// asks for none of it answers 403 to every release, so a gate nobody can satisfy would refuse a good release forever.
describe("the release gate can read the runs it judges", () => {
  it("grants the validate job actions: read", () => {
    expect(jobBlock(publish, "validate").join("\n")).toMatch(/^\s+actions: read$/m);
  });

  it("hands the gate a token, so the request is authenticated", () => {
    const validate = jobBlock(publish, "validate");
    // Match the step that runs it, not a comment that names it, and read the env block directly above that step.
    const index = validate.findIndex((line) => /^\s+run: .*require-recent-macos-nightly\.mjs/.test(line));
    expect(index).toBeGreaterThan(-1);
    expect(validate.slice(Math.max(0, index - 6), index).join("\n")).toMatch(/GH_TOKEN: \$\{\{ github\.token \}\}/);
  });
});
