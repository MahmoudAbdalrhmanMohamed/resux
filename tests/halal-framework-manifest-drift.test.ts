import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FRAMEWORK_RUNS_MANIFEST,
  MANIFEST_VERSION,
  getFrameworkOwnLiteralRuns,
  recordFrameworkRuns,
} from "../src/halal-core/scanner/frameworkOwnLines.js";

// The manifest tells the built-output scan which text belongs to the framework and can be left out. If dist changes and
// the manifest does not, the exclusion matches text that is gone and stops matching text that is there, and nothing
// fails: the scan simply sees more. `npx tsc -b` on its own does exactly that, rewriting dist without recording it, so
// the manifest carries a fingerprint of the files it was recorded from and loading it compares the two.

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function distWith(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "resux-framework-manifest-"));
  roots.push(root);
  const halalCore = path.join(root, "halal-core");
  mkdirSync(path.join(halalCore, "scanner"), { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(halalCore, name);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return halalCore;
}

function record(halalCore: string): string {
  const { runs, files, sources } = recordFrameworkRuns(halalCore);
  const manifestPath = path.join(halalCore, "scanner", FRAMEWORK_RUNS_MANIFEST);
  writeFileSync(manifestPath, `${JSON.stringify({ version: MANIFEST_VERSION, files, runs, sources })}\n`);
  return manifestPath;
}

const RULE_FILE = 'export const RULES = ["online", "casino", "jackpot", "betting"];\n';

describe("the framework run manifest", () => {
  it("loads when it describes the dist beside it", () => {
    const halalCore = distWith({ "rules.js": RULE_FILE });
    const manifestPath = record(halalCore);

    expect(getFrameworkOwnLiteralRuns(manifestPath).size).toBeGreaterThan(0);
  });

  it("refuses a manifest that describes files the dist no longer has", () => {
    const halalCore = distWith({ "rules.js": RULE_FILE });
    const manifestPath = record(halalCore);
    // What `npx tsc -b` does: rewrites the compiled file and leaves the manifest alone.
    writeFileSync(path.join(halalCore, "rules.js"), 'export const RULES = ["online", "casino", "jackpot", "wagering"];\n');

    expect(() => getFrameworkOwnLiteralRuns(manifestPath)).toThrow(/describes different files/);
  });

  it("refuses a manifest it cannot check at all", () => {
    const halalCore = distWith({ "rules.js": RULE_FILE });
    const manifestPath = path.join(halalCore, "scanner", FRAMEWORK_RUNS_MANIFEST);
    writeFileSync(manifestPath, `${JSON.stringify({ version: 1, files: 1, runs: ["abc"] })}\n`);

    expect(() => getFrameworkOwnLiteralRuns(manifestPath)).toThrow(/cannot trust|not one this version/);
  });
});
