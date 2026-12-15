import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { starterFeatures, starterTemplates } from "../src/create-features.js";

// The scaffolder's README is the only place a stranger meets `--template` and `--features`, and it documented two of
// the eight feature names, none of the eight templates and none of `--yes`, `--force` or `--package-manager`. A list
// that has to stay in step with the code is worth a test: the tables are read back and compared with the creator's own
// vocabulary, so adding a template without documenting it fails here instead of in someone's terminal.

const readmePath = path.resolve(import.meta.dirname, "../packages/create-resuxjs/README.md");

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`## ${heading}`);
  expect(start, `the README has no "## ${heading}" section`).toBeGreaterThan(-1);
  const next = markdown.indexOf("\n## ", start + 1);
  return next === -1 ? markdown.slice(start) : markdown.slice(start, next);
}

function tableNames(text: string): string[] {
  const names: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\|\s*`([^`]+)`\s*\|/.exec(line);
    if (match?.[1]) {
      names.push(match[1]);
    }
  }
  return names;
}

describe("create-resuxjs README", () => {
  it("documents every starter template", async () => {
    const readme = await readFile(readmePath, "utf8");
    expect(tableNames(section(readme, "Templates")).sort()).toEqual([...starterTemplates].sort());
  });

  it("documents every optional feature", async () => {
    const readme = await readFile(readmePath, "utf8");
    expect(tableNames(section(readme, "Optional features")).sort()).toEqual([...starterFeatures].sort());
  });

  it("documents the flags the creator accepts", async () => {
    const readme = await readFile(readmePath, "utf8");
    for (const flag of [
      "--template",
      "--features",
      "--hreflang",
      "--install",
      "--no-install",
      "--package-manager",
      "--force",
      "--yes",
      "--help",
    ]) {
      // A row may spell the flag with its value, as in `--template <name>`, so the flag only has to open the token.
      expect(readme, `the README does not document ${flag}`).toMatch(new RegExp(`\`${flag}(?:\\s[^\`]*)?\``));
    }
  });

  it("does not ship the heading that was not a sentence", async () => {
    const readme = await readFile(readmePath, "utf8");
    expect(readme).toContain("## What Gets Scaffolded?");
    expect(readme).not.toContain("What Gets Scaffolds?");
  });
});
