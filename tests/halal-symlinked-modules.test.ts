import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "../src/compiler/index.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import type { HalalCheckResult } from "../src/halal-core/status.js";

// A symlinked module is the one skip that used to be a fail-open: the scan dropped the link without a word, the build
// inlined the file behind it, and the report said the project was clean. Three rules now hold together:
//   a link that stays inside the project is followed and read, deduplicated by the target's real path, even when the
//   target is gitignored, because the build ships it;
//   a link that leaves the project is recorded as a skip, and the build refuses to inline a module through it;
//   and a module the scan would not read at all is refused at build, so no artifact can call an unread inline clean.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function write(root: string, file: string, text: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text, "utf8");
}

async function project(name: string): Promise<string> {
  const base = await mkdtemp(path.join(os.tmpdir(), `resux-symmod-${name}-`));
  roots.push(base);
  const root = path.join(base, "app");
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "pages/index.vue", '<script setup lang="ts">\nimport { label } from "../shared/label"\n</script>\n<template><main>{{ label }}</main></template>\n');
  await write(root, "shared/.keep", "");
  return root;
}

async function build(root: string): Promise<string> {
  try {
    await buildProject(root, path.join(root, ".resux"));
    return "";
  } catch (error) {
    return String(error);
  }
}

describe("a module reached through a symlink", () => {
  it("is refused at build when the link leaves the project, and the report says it was skipped", async () => {
    const root = await project("escape");
    const outside = path.join(path.dirname(root), "outside");
    await write(outside, "label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(outside, "label.ts"), path.join(root, "shared", "label.ts"), "file");

    const failure = await build(root);
    expect(failure).toContain("a module Halal Core does not scan");
    expect(failure).toContain("it resolves outside the project root, through a symlink");
    expect(failure).toContain("shared/label.ts");

    const scanned = scanProject(root);
    expect(scanned.scanSkips).toContainEqual({ path: "shared/label.ts", reason: "symlink" });
    expect(scanned.contentTexts.some((item) => item.file === "shared/label.ts")).toBe(false);
  }, 180000);

  it("is read and judged when the link stays inside the project", async () => {
    const root = await project("inside");
    await write(root, "content/label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(root, "content", "label.ts"), path.join(root, "shared", "label.ts"), "file");

    const scanned = scanProject(root);
    // Read once, not twice: the target is reached through the link and is also walked where it really lives.
    expect(scanned.contentTexts.filter((item) => item.file.endsWith("label.ts"))).toHaveLength(1);
    expect(evaluateRules(scanned, { projectType: "website" } as never).status).toBe("blocked");

    // The build may inline it: the scan read exactly what ships.
    expect(await build(root)).toBe("");
  }, 180000);

  it("is read even when its target is gitignored, because the build ships it", async () => {
    const root = await project("gitignored-target");
    await write(root, ".gitignore", "private\n");
    await write(root, "private/label.ts", 'export const label = "Casino roulette blackjack";\n');
    await symlink(path.join(root, "private", "label.ts"), path.join(root, "shared", "label.ts"), "file");

    const scanned = scanProject(root);
    expect(scanned.scanSkips).toContainEqual({ path: "private", reason: "gitignored" });
    expect(scanned.contentTexts.map((item) => item.file)).toContain("shared/label.ts");
    const report = generateHalalReport(scanned, { projectType: "website" } as never, path.join(root, ".output"));
    expect(report.status).toBe("blocked");
    const written = JSON.parse(await readFile(path.join(root, ".output", "halal-report.json"), "utf8")) as HalalCheckResult;
    expect(written.status).not.toBe("allowed");
    expect(written.matchedFiles).toContain("shared/label.ts");
  }, 180000);

  it("is refused when the module sits in a folder the scan skips, even without a symlink", async () => {
    const root = await project("gitignored-direct");
    await write(root, ".gitignore", "private\n");
    await write(root, "private/label.ts", 'export const label = "Casino roulette blackjack";\n');
    await write(root, "pages/index.vue", '<script setup lang="ts">\nimport { label } from "../private/label"\n</script>\n<template><main>{{ label }}</main></template>\n');

    const failure = await build(root);
    expect(failure).toContain("a module Halal Core does not scan");
    expect(failure).toContain("private/label.ts");
  }, 180000);
});
