import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanBuiltOutput, withBuiltOutputReviewPolicy, withoutMangledIdentifiers } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A minifier renames identifiers, and its names are base64 of a content digest: a clean build failed on a term that
// appeared inside one of them and nowhere else. The bundler's own source map records the modules the bundle was made
// from, so a name that occurs in none of them is one the minifier invented. The term is assembled here so this file
// never holds it as plain text.
const TERM = ["c", "s", "a", "M"].join("");
const MANGLED = `_kEx${TERM}9fQ2vRnogFBl52lb6kYnbQ9PQY`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Options {
  /** The bundle's own text, written to `.output/server/index.mjs`. */
  serverFile: string;
  /** The modules the map records as the bundle's inputs, by path relative to the app root. */
  inputs?: Record<string, string>;
  /** Project sources written into the app root but not listed as inputs: what the project itself wrote. */
  appFiles?: Record<string, string>;
  /** Leave the map out entirely, as a build that did not write one. */
  withoutMap?: boolean;
}

async function build({ serverFile, inputs = {}, appFiles = {}, withoutMap = false }: Options): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-mangled-names-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  for (const [relativePath, text] of Object.entries(appFiles)) {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  if (!withoutMap) {
    for (const [relativePath, text] of Object.entries(inputs)) {
      const file = path.join(root, relativePath);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, text);
    }
    const sources = Object.keys(inputs).map((relativePath) => path.relative(path.dirname(target), path.join(root, relativePath)));
    await writeFile(`${target}.map`, JSON.stringify({ version: 3, file: "index.mjs", sources, names: [], mappings: "" }));
  }
  return root;
}

function status(root: string) {
  return evaluateRules(
    {
      routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
      contentTexts: scanBuiltOutput(root), endpoints: [], dynamicFindings: [], allowedData: { applied: [], rejected: [] },
    } as never,
    withBuiltOutputReviewPolicy({}),
  ).status;
}

const CLEAN_INPUT = `export const page = { title: "hello" };\n`;

describe("built-output scan and names the minifier invented", () => {
  it("does not flag the term when it sits inside an identifier none of the bundle's inputs name", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      inputs: { "src/app.ts": CLEAN_INPUT },
    });
    expect(status(root)).toBe("allowed");
  });

  // Changed deliberately with the word-boundary rule: a term inside a longer run of letters or digits is a name, and a
  // name is not content, whether a minifier invented it or the project wrote it.
  it("does not flag the same term inside a name the project wrote, which the inputs do name", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      inputs: { "src/app.ts": `export const ${TERM}Count = 1;\n` },
    });
    expect(status(root)).toBe("allowed");
  });

  it("still flags the term as text, in a bundle whose inputs never name it", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\nconst title = "${TERM} images";\n`,
      inputs: { "src/app.ts": CLEAN_INPUT },
    });
    expect(status(root)).toBe("review_required");
  });

  // The map is a second opinion, not the record: the project's own sources are. A build that wrote no map no longer
  // falls back to scanning every name - the tree says what the project wrote, and a name it does not carry is blanked.
  it("decides on the project's own sources when the build wrote no map", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      appFiles: { "pages/index.vue": `<template><div>hello</div></template>\n` },
      withoutMap: true,
    });
    expect(status(root)).toBe("allowed");
  });

  it("does not flag the term when the build wrote no map and the project wrote the name", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      appFiles: { "pages/index.vue": `<script setup>const ${TERM}Count = 1;</script>\n` },
      withoutMap: true,
    });
    expect(status(root)).toBe("allowed");
  });

  // A map that names a source the build no longer has settles nothing, so that leg is silent - and the tree still
  // carries the name the project wrote, which is what keeps the hit.
  it("does not flag the term when a source the map lists does not resolve but the project wrote the name", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      inputs: { "src/app.ts": CLEAN_INPUT },
      appFiles: { "pages/index.vue": `<script setup>const ${TERM}Count = 1;</script>\n` },
    });
    await rm(path.join(root, "src/app.ts"));
    expect(status(root)).toBe("allowed");
  });

  it("blanks only the names the inputs never carry, and keeps every offset in place", () => {
    const text = `const ${MANGLED} = cacheControls;\n`;
    const out = withoutMangledIdentifiers(text, null, new Set(["cacheControls"]));
    expect(out).toHaveLength(text.length);
    expect(out).not.toContain(MANGLED);
    expect(out).toContain("const _");
    expect(out).toContain("cacheControls");
  });

  it("leaves the text alone when neither leg can be read", () => {
    const text = `const ${MANGLED} = 1;\n`;
    expect(withoutMangledIdentifiers(text, null, null)).toBe(text);
  });
});
