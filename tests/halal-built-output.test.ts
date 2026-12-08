import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanBuiltOutput, withBuiltOutputReviewPolicy } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-built-output-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

// Assembled so this test file itself never contains the literal flagged word.
const FLAGGED = ["on", "li", "ne", "-", "ca", "si", "no"].join("");

function evaluateOutput(root: string, policy: Record<string, unknown> = {}) {
  const contentTexts = scanBuiltOutput(root);
  return evaluateRules(
    {
      routes: [],
      pages: [],
      components: [],
      apiRoutes: [],
      metadata: {},
      envNames: [],
      dependencies: [],
      i18nWords: [],
      contentTexts,
      endpoints: [],
      allowedData: { applied: [], rejected: [] },
    },
    withBuiltOutputReviewPolicy(policy as never),
  );
}

describe("Halal Core built-output scan", () => {
  it("returns nothing when the project has no .output directory", async () => {
    const root = await project({ "pages/index.vue": "<template><p>hi</p></template>" });
    expect(scanBuiltOutput(root)).toEqual([]);
  });

  it("reads .output files with .output-prefixed labels", async () => {
    const root = await project({
      ".output/server/index.mjs": "export default {}",
      ".output/public/__resux/runtime-client.mjs": "export {}",
      "pages/index.vue": "<template><p>hi</p></template>",
    });
    const files = scanBuiltOutput(root).map((entry) => entry.file).sort();
    expect(files).toEqual([".output/public/__resux/runtime-client.mjs", ".output/server/index.mjs"]);
  });

  it("catches a blocked word that only exists in bundled output, as review-required not blocked", async () => {
    const root = await project({
      // Simulates dependency code bundled into the server build: the word never
      // appears in project source, so only the output pass can see it.
      ".output/server/chunks/vendor.mjs": `const locale = { game: "${FLAGGED}" };`,
    });
    const report = evaluateOutput(root);
    expect(report.status).toBe("review_required");
    expect(report.matchedFiles.some((file: string) => file.startsWith(".output/"))).toBe(true);
  });

  it("keeps an explicit project category action over the review downgrade", async () => {
    const root = await project({
      ".output/server/chunks/vendor.mjs": `const locale = { game: "${FLAGGED}" };`,
    });
    const report = evaluateOutput(root, { halalAI: { categories: { gambling: "block" } } });
    expect(report.status).toBe("blocked");
  });

  it("catches a blocked word placed past the old 2,000,000-character scan cap", { timeout: 240_000 }, async () => {
    // The variant passes used to stop at 2,000,000 characters, so padding a bundle pushed written text out of
    // reach. The word below sits past that mark in a file over it, and the build-level scan has to name the file.
    const padding = "x".repeat(2_100_000);
    const root = await project({
      ".output/server/chunks/big.mjs": `${padding}\nconst locale = { game: "${FLAGGED}" };`
    });
    const report = evaluateOutput(root);
    expect(report.status).toBe("review_required");
    expect(report.matchedFiles.some((file: string) => file.startsWith(".output/"))).toBe(true);
  });

  it("passes clean output", async () => {
    const root = await project({
      ".output/server/index.mjs": "export default { msg: 'fresh bread' }",
    });
    expect(evaluateOutput(root).status).toBe("allowed");
  });
});

// Parsing a multi-megabyte bundle is slow on a loaded Windows runner, so these tests get a generous timeout.
describe("Halal Core built-output scan and the framework's own rule lists", { timeout: 240_000 }, () => {
  // A real minified bundle of the framework's rules, like the one a serverless target ships.
  const bundles = new Map<boolean, string>();

  async function minified(minify = true): Promise<string> {
    const cached = bundles.get(minify);
    if (cached !== undefined) {
      return cached;
    }
    const { buildSync } = await import("esbuild");
    const entry = path.join(import.meta.dirname, "..", "dist", "halal-core", "index.js");
    const result = buildSync({
      entryPoints: [entry],
      bundle: true,
      minify,
      format: "esm",
      platform: "node",
      write: false,
      logLevel: "silent",
      external: ["node:*"],
    });
    const text = result.outputFiles[0].text;
    bundles.set(minify, text);
    return text;
  }

  it("does not flag them after a bundler minified them into one line", async () => {
    const code = await minified();
    const root = await project({ ".output/server/index.mjs": code });
    expect(evaluateOutput(root).status).toBe("allowed");
  });

  it("does not flag them in an unminified bundle that kept names and comments", async () => {
    const root = await project({ ".output/server/index.mjs": await minified(false) });
    expect(evaluateOutput(root).status).toBe("allowed");
  });

  it("still flags a blocked word in project code that sits in the same bundle", async () => {
    const code = await minified();
    const root = await project({
      ".output/server/index.mjs": `${code}\nconst userData=["${FLAGGED}","x","y"];\n`,
    });
    expect(evaluateOutput(root).status).toBe("review_required");
  });

  it("scans a dictionary again once an entry was added to it", async () => {
    const bundle = await minified();
    expect(bundle).toContain("/casino/i");
    const edited = bundle.replace("/casino/i", `/casino/i,/${FLAGGED}/i`);
    const root = await project({ ".output/server/index.mjs": edited });
    expect(evaluateOutput(root).status).toBe("review_required");
  });

  it("scans a dictionary that was edited in the installed files after the build", async () => {
    const { cpSync, mkdtempSync, readFileSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { buildSync } = await import("esbuild");
    const repoRoot = path.join(import.meta.dirname, "..");
    const copy = mkdtempSync(path.join(tmpdir(), "resux-dist-edit-"));
    cpSync(path.join(repoRoot, "dist"), copy, { recursive: true });
    const rules = path.join(copy, "halal-core", "rules", "gamblingRules.js");
    const original = readFileSync(rules, "utf8");
    expect(original).toContain("/casino/i");
    // Same edit as a tampered install: an extra entry in the installed rule file, manifest untouched.
    writeFileSync(rules, original.replace("/casino/i", `/casino/i,/${FLAGGED}/i`));
    const bundle = buildSync({
      entryPoints: [path.join(copy, "halal-core", "index.js")],
      bundle: true,
      minify: true,
      format: "esm",
      platform: "node",
      packages: "external",
      write: false,
      logLevel: "silent",
    }).outputFiles[0].text;
    const root = await project({ ".output/server/index.mjs": bundle });
    expect(evaluateOutput(root).status).toBe("review_required");
  });

  it("ships a manifest of recorded runs that the scan reads", async () => {
    const { frameworkRunsManifestPath, getFrameworkOwnLiteralRuns } = await import("../src/halal-core/scanner/frameworkOwnLines.js");
    const manifest = frameworkRunsManifestPath();
    expect(manifest).not.toBeNull();
    expect(getFrameworkOwnLiteralRuns(manifest).size).toBeGreaterThan(1000);
  });

  it("leaves nothing out when the manifest is missing", async () => {
    const { getFrameworkOwnLiteralRuns } = await import("../src/halal-core/scanner/frameworkOwnLines.js");
    expect(getFrameworkOwnLiteralRuns("/nonexistent/framework-runs.json").size).toBe(0);
  });

  it("leaves source maps out of this pass", async () => {
    const root = await project({ ".output/server/index.mjs.map": JSON.stringify({ sourcesContent: [`const a="${FLAGGED}"`] }) });
    expect(scanBuiltOutput(root)).toEqual([]);
  });
});
