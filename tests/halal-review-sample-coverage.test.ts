import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createReviewRequest } from "../src/halal-core/review/createReviewRequest.js";

// The review request carries a redacted sample of the project. It is not on the enforcement path - it cannot block or
// clear a build - and that is exactly why it has to say what it is: a sample that read like a verdict would be a
// judgement about files nobody read. Each case here pins one of the things the sample has to name: the part of each
// file the excerpt leaves out, the translations past the cap, the paths the content scan never opened, and the fact
// that it carries no status at all.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-review-sample-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content, "utf8");
  }
  return root;
}

type Sample = {
  authority?: { kind?: string; authoritative?: boolean; canAllowOrBlockABuild?: boolean; statement?: string };
  translations?: { shown?: string[]; total?: number; notShown?: number };
  files?: Array<{
    file: string;
    characters?: number;
    excerpt?: { charactersShown?: number; charactersNotShown?: number };
    mentionsHttpsOrCrypto?: boolean;
  }>;
  evidenceCoverage?: {
    authoritative?: boolean;
    kind?: string;
    fileExcerptLimit?: number;
    translationLimit?: number;
    filesListed?: number;
    charactersShown?: number;
    charactersNotShown?: number;
    filesWithCharactersNotShown?: number;
    translationsShown?: number;
    translationsNotShown?: number;
    pathsNotRead?: {
      count?: number;
      byReason?: Record<string, number>;
      listed?: Array<{ path: string; reason: string }>;
      notListed?: number;
      note?: string;
    };
    neverInThisSample?: string[];
  };
  status?: unknown;
};

async function sampleOf(files: Record<string, string>): Promise<Sample> {
  const root = await project({
    "package.json": JSON.stringify({ name: "sample-app" }),
    ...files,
  });
  const requestPath = createReviewRequest(root, {}, path.join(root, ".output"));
  const request = JSON.parse(await readFile(requestPath, "utf8")) as { projectSample?: Sample; projectSummary?: unknown };
  // The key itself says what the object is. A request that still called it a summary would read as a description of
  // the whole project.
  expect(request.projectSummary).toBeUndefined();
  return request.projectSample ?? {};
}

describe("the review request's project sample", () => {
  it("carries no verdict and says it cannot allow or block a build", async () => {
    const sample = await sampleOf({ "pages/index.vue": "<template><main>Home</main></template>\n" });

    expect(sample).not.toHaveProperty("status");
    expect(sample.authority).toMatchObject({ kind: "sample", authoritative: false, canAllowOrBlockABuild: false });
    expect(sample.authority?.statement).toContain("not a scan result");
    expect(sample.evidenceCoverage?.authoritative).toBe(false);
  });

  it("names the part of each file the excerpt leaves out", async () => {
    const body = "x".repeat(400);
    const sample = await sampleOf({ "pages/long.vue": `<template><main>${body}</main></template>\n` });

    const entry = sample.files?.find((file) => file.file === "pages/long.vue");
    expect(entry?.excerpt?.charactersShown).toBe(100);
    expect(entry?.characters).toBeGreaterThan(400);
    // The number a reader can act on: how much of this file the excerpt did not show.
    expect(entry?.excerpt?.charactersNotShown).toBe((entry?.characters ?? 0) - 100);
    expect(sample.evidenceCoverage?.filesWithCharactersNotShown).toBe(1);
    expect(sample.evidenceCoverage?.charactersNotShown).toBe(entry?.excerpt?.charactersNotShown);
    expect(sample.evidenceCoverage?.charactersShown).toBe(
      (sample.files ?? []).reduce((total, file) => total + (file.excerpt?.charactersShown ?? 0), 0),
    );
  });

  it("names the translations past the cap instead of showing a short list as the whole catalog", async () => {
    const catalog: Record<string, string> = {};
    for (let index = 0; index < 60; index += 1) catalog[`key${index}`] = `word${index}`;
    const sample = await sampleOf({ "i18n/en.json": JSON.stringify(catalog) });

    expect(sample.translations?.shown).toHaveLength(50);
    expect(sample.translations?.total).toBe(60);
    expect(sample.translations?.notShown).toBe(10);
    expect(sample.evidenceCoverage?.translationsShown).toBe(50);
    expect(sample.evidenceCoverage?.translationsNotShown).toBe(10);
    expect(sample.evidenceCoverage?.totalTranslations).toBe(60);
  });

  it("names the paths the content scan did not read, with the reason for each", async () => {
    const sample = await sampleOf({
      ".gitignore": "private-notes/\n",
      "private-notes/notes.md": "a folder the project decided to leave out\n",
      "pages/index.vue": "<template><main>Home</main></template>\n",
    });

    const paths = sample.evidenceCoverage?.pathsNotRead;
    expect(paths?.count).toBeGreaterThan(0);
    expect(paths?.byReason?.gitignored).toBeGreaterThan(0);
    expect(paths?.listed).toContainEqual({ path: "private-notes", reason: "gitignored" });
    expect(paths?.notListed).toBe(0);
    expect(paths?.note).toContain("was not read");
    // The scan read the page, so the sample must not claim the project had nothing to show.
    expect(sample.files?.map((file) => file.file)).toContain("pages/index.vue");
  });

  it("says which kinds of file it never contains", async () => {
    const sample = await sampleOf({ "pages/index.vue": "<template><main>Home</main></template>\n" });

    const never = sample.evidenceCoverage?.neverInThisSample ?? [];
    expect(never.join("\n")).toContain("Binary and non-text files");
    expect(never.join("\n")).toContain("package-lock.json");
  });
});
