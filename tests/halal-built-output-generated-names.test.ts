import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanBuiltOutput, scanBuiltOutputParts, withBuiltOutputReviewPolicy, withoutGeneratedNames } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A build failed the built-output scan on a clean app. The hit was the four letters of a child-safety term at offset 4
// of a generated chunk name: the content hash the bundler made for that chunk, which nobody typed and which changes
// whenever the chunk changes. The term is assembled here so this file never holds it as plain text.
const TERM = ["c", "s", "a", "M"].join("");
const CHUNK_HASH = `${TERM}-KMr`;
const ASSET_HASH = `${TERM}7qZ9`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function build(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-generated-names-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  return root;
}

function status(root: string) {
  return evaluateRules(
    {
      routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
      contentTexts: scanBuiltOutput(root), endpoints: [], allowedData: { applied: [], rejected: [] },
    } as never,
    withBuiltOutputReviewPolicy({}),
  ).status;
}

describe("built-output scan and generated names", () => {
  it("does not flag the term when it sits inside a generated chunk name", async () => {
    expect(CHUNK_HASH).toHaveLength(8);
    const root = await build(`const lazy = () => import("./chunks/raw/m68.${CHUNK_HASH}.mjs");\n`);
    expect(status(root)).toBe("allowed");
  });

  it("records a generated name filter as a partial exclusion, not a clean read of that span", async () => {
    const root = await build(`const lazy = () => import("./chunks/raw/m68.${CHUNK_HASH}.mjs");\n`);
    const scan = scanBuiltOutputParts(root);
    expect(scan.appTexts.some(({ file }) => file === ".output/server/index.mjs")).toBe(true);
    expect(scan.scanSkips).toContainEqual({ path: ".output/server/index.mjs", reason: "generated hash or build ID" });
  });

  it("does not flag it in the compressed copies Nitro writes beside a chunk", async () => {
    const root = await build(`const names = ["m68.${CHUNK_HASH}.mjs.br", "m68.${CHUNK_HASH}.mjs.gz"];\n`);
    expect(status(root)).toBe("allowed");
  });

  it("does not flag it in a generated client asset name", async () => {
    const root = await build(`const files = ["./_nuxt/main.${ASSET_HASH}.js", "./_nuxt/main.${ASSET_HASH}.css"];\n`);
    expect(status(root)).toBe("allowed");
  });

  it("does not flag it inside the build id the server bundle carries", async () => {
    const root = await build(`const config = {"buildId":"x1${TERM}y","appId":"resux-app"};\n`);
    expect(status(root)).toBe("allowed");
  });

  it("still flags the same four letters as real text in the same file", async () => {
    const root = await build(`import("./chunks/raw/m68.${CHUNK_HASH}.mjs");\nconst page = { title: "${TERM} images" };\n`);
    expect(status(root)).toBe("review_required");
  });

  it("still flags the term in a name the project chose", async () => {
    const root = await build(`import("./chunks/raw/${TERM}-notes.mjs");\n`);
    expect(status(root)).toBe("review_required");
  });

  it("blanks only the generated segment and keeps every offset in place", () => {
    const text = `import("./chunks/raw/m68.${CHUNK_HASH}.mjs.br"); const asset = "main.${ASSET_HASH}.js";`;
    const out = withoutGeneratedNames(text);
    expect(out).toHaveLength(text.length);
    expect(out.toLowerCase()).not.toContain(TERM.toLowerCase());
    expect(out).toContain("./chunks/raw/m68.");
    expect(out).toContain(".mjs.br");
    expect(out).toContain('const asset = "main.');
  });

  it("leaves a hand-written asset name alone", () => {
    const text = `const a = "app.sections.js"; const b = "report.summary.mjs";`;
    expect(withoutGeneratedNames(text)).toBe(text);
  });

  it("still scans a name-shaped word with digits after a chunk prefix", () => {
    // Blanking every eight-character segment after `mNN.` took real names out of the scan: a hash carries mixed case, a
    // name does not. This one is a name, and the word inside it has to be read.
    const text = `import("./chunks/raw/m68.casino99.mjs");`;
    expect(withoutGeneratedNames(text)).toBe(text);
  });

  // Changed deliberately with the word-boundary rule: "casino" inside "casino99" is a name, not content, so the scan
  // reads the name and reports nothing. The blanking function is still pinned above, which is what this case was for.
  it("reads a name-shaped chunk name and reports no word in it", async () => {
    const root = await build(`import("./chunks/raw/m68.casino99.mjs");\n`);
    const results = scanBuiltOutput(root, path.join(root, ".resux"));
    const report = evaluateRules({
      routes: [],
      pages: [],
      components: [],
      apiRoutes: [],
      metadata: {},
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: results,
      endpoints: [],
      dynamicFindings: [],
      allowedData: { applied: [], rejected: [] },
    }, withBuiltOutputReviewPolicy({}));
    expect(report.status).toBe("allowed");
  });
});
