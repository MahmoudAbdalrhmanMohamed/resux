// The recut script's two decisions, tested without a git remote or a registry: which files a bump may carry, and what
// regenerating the lock actually moved. Both are comparisons over plain data, which is why they live in a lib.

import { describe, expect, it } from "vitest";
import { formatLockChanges, isEmptySummary, isRecutBranchName, nonBumpFiles, summariseLockChanges } from "../scripts/lib/lockfile-recut.mjs";

const lock = (packages) => ({ lockfileVersion: 3, packages: { "": { name: "resuxjs" }, ...packages } });

describe("which files a bump may carry", () => {
  it("accepts the two files a bump owns and nothing else", () => {
    expect(nonBumpFiles(["package.json", "package-lock.json"])).toEqual([]);
    expect(nonBumpFiles(["package.json"])).toEqual([]);
  });

  it("names every file that is not part of a bump", () => {
    expect(nonBumpFiles(["package.json", "src/create.ts", "package-lock.json", ".github/dependabot.yml"])).toEqual([
      "src/create.ts",
      ".github/dependabot.yml",
    ]);
  });

  it("treats an empty change set as carrying no strays, so the caller decides what that means", () => {
    expect(nonBumpFiles([])).toEqual([]);
  });
});

describe("which branch names the recut will use", () => {
  it("accepts the shapes a Dependabot branch actually has", () => {
    expect(isRecutBranchName("dependabot/npm_and_yarn/vite-8.4.4")).toBe(true);
    expect(isRecutBranchName("dependabot/npm_and_yarn/typescript-eslint-8.75.0")).toBe(true);
    expect(isRecutBranchName("fix/lockfile-nested-rollup")).toBe(true);
  });

  it("refuses anything git could read as an option, a ref traversal or a second command", () => {
    expect(isRecutBranchName("-u")).toBe(false);
    expect(isRecutBranchName("--upload-pack=curl evil")).toBe(false);
    expect(isRecutBranchName("dependabot/../../main")).toBe(false);
    expect(isRecutBranchName("dependabot/x;rm -rf /")).toBe(false);
    expect(isRecutBranchName("dependabot/x && whoami")).toBe(false);
    expect(isRecutBranchName("dependabot/x y")).toBe(false);
    expect(isRecutBranchName("")).toBe(false);
    expect(isRecutBranchName(undefined)).toBe(false);
  });
});

describe("what regenerating the lock changed", () => {
  it("reports a bump as one changed entry and leaves everything else alone", () => {
    const before = lock({
      "node_modules/eslint": { version: "10.16.0" },
      "node_modules/rollup": { version: "4.71.1" },
    });
    const after = lock({
      "node_modules/eslint": { version: "10.17.0" },
      "node_modules/rollup": { version: "4.71.1" },
    });

    const summary = summariseLockChanges(before, after);
    expect(summary.changed).toEqual([{ name: "node_modules/eslint", from: "10.16.0", to: "10.17.0" }]);
    expect(summary.added).toEqual([]);
    expect(summary.removed).toEqual([]);
  });

  it("reports the packages that appeared and disappeared, which a re-resolution shows as removed platform entries", () => {
    const before = lock({
      "node_modules/rollup": { version: "4.71.1" },
      "node_modules/@rollup/rollup-win32-x64-msvc": { version: "4.71.1" },
    });
    const after = lock({ "node_modules/rolldown": { version: "1.5.1" } });

    const summary = summariseLockChanges(before, after);
    expect(summary.added).toEqual([{ name: "node_modules/rolldown", to: "1.5.1" }]);
    expect(summary.removed).toEqual([
      { name: "node_modules/@rollup/rollup-win32-x64-msvc", from: "4.71.1" },
      { name: "node_modules/rollup", from: "4.71.1" },
    ]);
    expect(summary.changed).toEqual([]);
  });

  it("counts a reordering of the same tree as no change at all", () => {
    const before = lock({
      "node_modules/b": { version: "1.0.0" },
      "node_modules/a": { version: "1.0.0" },
    });
    const after = lock({
      "node_modules/a": { version: "1.0.0" },
      "node_modules/b": { version: "1.0.0" },
    });

    expect(isEmptySummary(summariseLockChanges(before, after))).toBe(true);
    expect(formatLockChanges(summariseLockChanges(before, after))).toBe("  (no change)");
  });

  it("prints one line per entry so the bump can be read on its own", () => {
    const before = lock({ "node_modules/eslint": { version: "10.16.0" }, "node_modules/gone": { version: "1.0.0" } });
    const after = lock({ "node_modules/eslint": { version: "10.17.0" }, "node_modules/fresh": { version: "2.0.0" } });

    expect(formatLockChanges(summariseLockChanges(before, after))).toBe(
      ["  changed node_modules/eslint 10.16.0 -> 10.17.0", "  added   node_modules/fresh 2.0.0", "  removed node_modules/gone 1.0.0"].join("\n"),
    );
  });
});
