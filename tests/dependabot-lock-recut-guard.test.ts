// The recut workflow's bump guard runs as an inline script inside the workflow, so that a bump branch cannot change
// it: the copy that runs is the base commit's. The cost of that choice is that nothing exercised it, and a guard that
// refuses a legitimate bump is invisible until a real Dependabot branch arrives - which is what happened. These tests
// pull the script out of the workflow and run it, so they cannot drift from the shipped guard.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = process.cwd();
// A windows-latest checkout writes CRLF into the working tree, and the guard is found by matching the heredoc's
// newlines, so the text is normalised before it is read: without this the file throws on Windows and nowhere else.
const workflow = readFileSync(path.join(root, ".github/workflows/dependabot-lock-recut.yml"), "utf8").replace(/\r\n/g, "\n");
const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

function dedent(block: string) {
  const lines = block.split("\n");
  const indents = lines.filter((line) => line.trim() !== "").map((line) => line.length - line.trimStart().length);
  const strip = Math.min(...indents);
  return lines.map((line) => line.slice(strip)).join("\n");
}

const guardSource = (() => {
  const match = workflow.match(/<<'NODE'\n([\s\S]*?)\n\s*NODE\n/);
  if (!match) throw new Error("the inline bump guard is not in the workflow any more");
  return dedent(match[1]);
})();

function runGuard(base: unknown, head: unknown) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "recut-guard-"));
  const scriptPath = path.join(dir, "guard.cjs");
  const basePath = path.join(dir, "base.json");
  const headPath = path.join(dir, "head.json");
  writeFileSync(scriptPath, guardSource);
  writeFileSync(basePath, JSON.stringify(base, null, 2));
  writeFileSync(headPath, JSON.stringify(head, null, 2));
  try {
    execFileSync(process.execPath, [scriptPath, basePath, headPath], { stdio: "pipe", encoding: "utf8" });
    return { accepted: true, output: "" };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    return { accepted: false, output: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

const copy = () => structuredClone(packageJson);

describe("the recut workflow's bump guard", () => {
  it("accepts the repository's own package.json against itself", () => {
    // A package.json compared with itself is the one input that must always pass. It did not: the guard flattened
    // arrays to their values and compared them by reference, so `keywords`, `files` and `deploy.buildOnlyDependencies`
    // differed from themselves and every bump was refused.
    const result = runGuard(packageJson, copy());
    expect(result.output).not.toContain("keywords");
    expect(result.accepted).toBe(true);
  });

  it("accepts a single version bump", () => {
    const head = copy();
    head.devDependencies.vitest = "^4.1.12";
    expect(runGuard(packageJson, head).accepted).toBe(true);
  });

  it("refuses a dependency that was added", () => {
    const head = copy();
    head.devDependencies["a-dependency-that-was-never-here"] = "^1.0.0";
    const result = runGuard(packageJson, head);
    expect(result.accepted).toBe(false);
    expect(result.output).toContain("does not add a dependency");
  });

  it("refuses a dependency that was removed", () => {
    const head = copy();
    delete head.devDependencies.vitest;
    const result = runGuard(packageJson, head);
    expect(result.accepted).toBe(false);
    expect(result.output).toContain("does not remove a dependency");
  });

  it("refuses a lifecycle script, which the dispatched CI would run", () => {
    const head = copy();
    head.scripts.postinstall = "node ./scripts/whatever.mjs";
    const result = runGuard(packageJson, head);
    expect(result.accepted).toBe(false);
    expect(result.output).toContain("scripts.postinstall");
  });

  it("refuses a specifier that is not a version range", () => {
    const head = copy();
    head.devDependencies.vitest = "git+https://github.com/someone/else.git";
    const result = runGuard(packageJson, head);
    expect(result.accepted).toBe(false);
    expect(result.output).toContain("is not a plain version range");
  });

  it("refuses a change to a field that is not a dependency", () => {
    const head = copy();
    head.files = [...head.files, "extra/"];
    const result = runGuard(packageJson, head);
    expect(result.accepted).toBe(false);
    expect(result.output).toContain("files");
  });
});
