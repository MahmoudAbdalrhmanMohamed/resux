import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A base64 blob whose decoded bytes are not text was replaced with "[embedded data]" and never inspected, so a file
// whose only content was such a blob scanned clean. Content that is readable but cannot be judged is a review finding
// naming the file, not a silent placeholder.

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function projectWithPage(source: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-blob-review-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "blob-review", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), source);
  return root;
}

function reviewReport(root: string) {
  const scanned = scanProject(root);
  return {
    scanned,
    report: evaluateRules({
      routes: scanned.routes,
      pages: scanned.pages,
      components: scanned.components,
      apiRoutes: scanned.apiRoutes,
      metadata: scanned.metadata,
      envNames: scanned.envNames,
      dependencies: scanned.dependencies,
      i18nWords: scanned.i18nWords,
      contentTexts: scanned.contentTexts,
      endpoints: scanned.endpoints,
      dependencyMetadata: scanned.dependencyMetadata,
      dynamicFindings: scanned.dynamicFindings,
      allowedData: scanned.allowedData,
    }, {}),
  };
}

describe("a base64 blob whose decoded bytes are not text", () => {
  it("becomes a review finding naming the file instead of a silent placeholder", async () => {
    // UTF-16 text: the decoded bytes are half NUL, so the printable-ratio check refuses to call them text.
    const payload = Buffer.from("hidden content here", "utf16le").toString("base64");
    const root = await projectWithPage(`<template><main>ok</main></template>\n<!-- data:text/plain;base64,${payload} -->\n`);

    const { scanned, report } = reviewReport(root);

    expect(scanned.dynamicFindings.length).toBeGreaterThan(0);
    expect(scanned.dynamicFindings[0]!.file).toBe("pages/index.vue");
    expect(scanned.dynamicFindings[0]!.construct).toContain("embedded data");
    expect(report.status).toBe("review_required");
    expect(JSON.stringify(report)).toContain("pages/index.vue");
  }, 30_000);

  it("records a binary run outside a data URI, which used to be dropped without a word", async () => {
    // A long mixed-case run with no data: prefix decodes to bytes that are not text. The scan replaces it with a
    // placeholder and never reads it, so the file is uninspected rather than clean, and the finding says which shape it
    // came in - a reader who looks for a data URI and finds none has been sent to the wrong place.
    const payload = Buffer.from("hidden content here and more of it ".repeat(12), "utf16le").toString("base64");
    const root = await projectWithPage(`<template><main>ok</main></template>\n<!-- token ${payload} end -->\n`);

    const { scanned, report } = reviewReport(root);

    expect(scanned.dynamicFindings.length).toBeGreaterThan(0);
    expect(scanned.dynamicFindings[0]!.file).toBe("pages/index.vue");
    expect(scanned.dynamicFindings[0]!.construct).toContain("embedded data");
    expect(JSON.stringify(scanned.dynamicFindings[0])).toContain("outside a data: URI");
    expect(report.status).toBe("review_required");
  }, 30_000);

  it("still scans a text data URI it can decode, and reports nothing for it", async () => {
    const payload = Buffer.from("visit our online casino jackpot", "utf8").toString("base64");
    const root = await projectWithPage(`<template><main>ok</main></template>\n<!-- data:text/plain;base64,${payload} -->\n`);

    const { scanned, report } = reviewReport(root);

    expect(scanned.contentTexts.some((entry) => entry.text.includes("casino"))).toBe(true);
    expect(scanned.dynamicFindings.length).toBe(0);
    expect(report.status).not.toBe("allowed");
  }, 30_000);
});

it("records non-text media excluded by scope without changing the keyword verdict", async () => {
  const payload = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3]).toString("base64");
  const root = await projectWithPage(`<template><img src="data:image/png;base64,${payload}"></template>`);
  const scanned = scanProject(root);
  const report = evaluateRules(scanned, {});
  expect(report.status).toBe("allowed");
  expect(report.scanSkips).toContainEqual({ path: "pages/index.vue", reason: "embedded non-text data URI" });
});
