import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { findDynamicConstructs } from "../src/halal-core/scanner/dynamicConstructs.js";
import { foldDerivedStrings } from "../src/halal-core/scanner/foldConstants.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import type { DynamicConstructFinding } from "../src/halal-core/scanner/dynamicConstructs.js";

// Content a scan helper cannot inspect is content the report must not call clean. Each case here used to return
// nothing for the item it could not read - an empty finding list, an undecoded run - so the file passed as if the
// scanner had looked and found nothing. The control flow is unchanged: the file is still scanned as text. What changed
// is the verdict, which is now review_required with the reason recorded against the file.

const roots: string[] = [];
const BUDGET = 2_000_000;

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-uninspectable-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }), "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  return root;
}

function scan(root: string): DynamicConstructFinding[] {
  const findings: DynamicConstructFinding[] = [];
  scanContentFiles(root, root, new Set(), new Map(), undefined, findings);
  return findings;
}

describe("a file past the analysis budget", () => {
  it("reports the run-time-built strings it could not analyze, naming the file and the budget", async () => {
    const root = await project("construct-budget");
    const padding = `// ${"pad ".repeat(20)}\n`.repeat(Math.ceil(BUDGET / 84));
    await writeFile(
      path.join(root, "pages", "big.vue"),
      `<script>eval(atob(input))</script>\n${padding}`,
      "utf8",
    );

    const findings = scan(root);

    expect(findings.some((finding) => finding.file === "pages/big.vue")).toBe(true);
    const budget = findings.find((finding) => finding.snippet.includes("analysis budget"));
    expect(budget).toBeDefined();
    expect(budget?.snippet).toContain("the strings it builds at run time were not analyzed");
    expect(budget?.construct).toBe("source the analyzer could not read");
  }, 60_000);

  it("reports the strings it could not assemble, on the same rule", async () => {
    const root = await project("fold-budget");
    const padding = `// ${"pad ".repeat(20)}\n`.repeat(Math.ceil(BUDGET / 84));
    await writeFile(
      path.join(root, "pages", "big-fold.vue"),
      `<script>const label = "ca" + "sino"</script>\n${padding}`,
      "utf8",
    );

    const findings = scan(root);

    const folded = findings.find((finding) => finding.snippet.includes("strings it assembles"));
    expect(folded).toBeDefined();
    expect(folded?.file).toBe("pages/big-fold.vue");
  }, 60_000);

  it("records the reason for the caller that takes findings, and keeps the old fallback otherwise", () => {
    const text = `eval(atob(input))\n${"pad\n".repeat(BUDGET / 4)}`;
    const constructFailures: string[] = [];
    const foldFailures: string[] = [];
    expect(findDynamicConstructs("big.vue", text, (message) => constructFailures.push(message))).toEqual([]);
    expect(foldDerivedStrings("big.vue", text, (message) => foldFailures.push(message))).toEqual([]);
    expect(constructFailures).toHaveLength(1);
    expect(constructFailures[0]).toContain("the analysis budget is 2000000");
    expect(foldFailures).toHaveLength(1);
    expect(foldFailures[0]).toContain("the strings it assembles were not analyzed");
    // With nowhere to record the reason the scan is not stopped: a size limit must not take a build down.
    expect(findDynamicConstructs("big.vue", text)).toEqual([]);
    expect(foldDerivedStrings("big.vue", text)).toEqual([]);
  }, 60_000);
});

describe("the verdict for a project the scan could not fully inspect", () => {
  it("names the file when the template expression budget omits analysis", async () => {
    const root = await project("template-expression-budget");
    await writeFile(path.join(root, "pages", "many.vue"), `<template><main>${"{{ 'small' + 'label' }}".repeat(2001)}</main></template>`);
    const verdict = evaluateRules(scanProject(root), { projectType: "website" } as never);
    expect(verdict.status).toBe("review_required");
    expect(verdict.reasons.join("\n")).toContain("pages/many.vue");
    expect(verdict.reasons.join("\n")).toContain("2000 template expressions");
  }, 30_000);

  it("keeps results it could fold and marks a size-capped expression as unchecked", () => {
    const reasons: string[] = [];
    const found = foldDerivedStrings("source.ts", 'const a = "first" + " part"; const b = "x".repeat(5000);', (reason) => reasons.push(reason));
    expect(found).toContain("first part");
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toContain("4096 result characters");
  });

  it("is review_required, not allowed, when a file is past the budget", async () => {
    const root = await project("verdict-budget");
    const padding = `// ${"pad ".repeat(20)}\n`.repeat(Math.ceil(BUDGET / 84));
    await writeFile(path.join(root, "pages", "big.vue"), `<script>const a = "x"</script>\n${padding}`, "utf8");

    const scanned = scanProject(root);
    const verdict = evaluateRules(scanned, { projectType: "website" } as never);

    expect(verdict.status).toBe("review_required");
    expect(verdict.reasons.join("\n")).toContain("pages/big.vue");
  }, 60_000);

  it("stays allowed for a project the scan could read in full", async () => {
    const root = await project("verdict-clean");
    await writeFile(
      path.join(root, "pages", "index.vue"),
      '<script setup lang="ts">\nconst title = "Welcome"\n</script>\n<template><main>{{ title }}</main></template>\n',
      "utf8",
    );

    const scanned = scanProject(root);
    const verdict = evaluateRules(scanned, { projectType: "website" } as never);

    expect(verdict.status).toBe("allowed");
    expect(verdict.reasons).toEqual([]);
  }, 30_000);
});
