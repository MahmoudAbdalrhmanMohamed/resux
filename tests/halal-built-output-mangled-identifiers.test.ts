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
  /** Leave the map out entirely, as a build that did not write one. */
  withoutMap?: boolean;
}

async function build({ serverFile, inputs = {}, withoutMap = false }: Options): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-mangled-names-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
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

  it("still flags the same term inside a name the project wrote, which the inputs do name", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      inputs: { "src/app.ts": `export const ${TERM}Count = 1;\n` },
    });
    expect(status(root)).toBe("review_required");
  });

  it("still flags the term as text, in a bundle whose inputs never name it", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\nconst title = "${TERM} images";\n`,
      inputs: { "src/app.ts": CLEAN_INPUT },
    });
    expect(status(root)).toBe("review_required");
  });

  it("falls back to today's verdict when the build wrote no map", async () => {
    const root = await build({ serverFile: `const ${MANGLED} = 1;\n`, withoutMap: true });
    expect(status(root)).toBe("review_required");
  });

  it("falls back when a source the map lists does not resolve", async () => {
    const root = await build({ serverFile: `const ${MANGLED} = 1;\n`, inputs: { "src/app.ts": CLEAN_INPUT } });
    await rm(path.join(root, "src/app.ts"));
    expect(status(root)).toBe("review_required");
  });

  it("blanks only the names the inputs never carry, and keeps every offset in place", () => {
    const text = `const ${MANGLED} = cacheControls;\n`;
    const out = withoutMangledIdentifiers(text, new Set(["cacheControls"]));
    expect(out).toHaveLength(text.length);
    expect(out).not.toContain(MANGLED);
    expect(out).toContain("const _");
    expect(out).toContain("cacheControls");
  });

  it("leaves the text alone when the inputs cannot be read", () => {
    const text = `const ${MANGLED} = 1;\n`;
    expect(withoutMangledIdentifiers(text, null)).toBe(text);
  });
});
