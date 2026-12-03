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

  it("passes clean output", async () => {
    const root = await project({
      ".output/server/index.mjs": "export default { msg: 'fresh bread' }",
    });
    expect(evaluateOutput(root).status).toBe("allowed");
  });
});

describe("Halal Core built-output scan and the framework's own rule lists", () => {
  const distRules = path.join(import.meta.dirname, "..", "dist", "halal-core", "rules");

  async function frameworkRuleText(): Promise<string> {
    const { readdirSync, readFileSync } = await import("node:fs");
    const files = readdirSync(distRules).filter((name) => name.endsWith(".js"));
    return files.map((name) => readFileSync(path.join(distRules, name), "utf8")).join("\n");
  }

  it("does not flag the framework's own rule dictionaries when a target bundles them", async () => {
    const ruleText = await frameworkRuleText();
    expect(ruleText.length).toBeGreaterThan(1000);
    const root = await project({ ".output/server/index.mjs": ruleText });
    expect(evaluateOutput(root).status).toBe("allowed");
  });

  it("still flags a blocked word in project code that sits in the same bundle", async () => {
    const ruleText = await frameworkRuleText();
    const root = await project({
      ".output/server/index.mjs": `${ruleText}\nconst userData = { game: "${FLAGGED}" };\n`,
    });
    expect(evaluateOutput(root).status).toBe("review_required");
  });

  it("scans a rule line again once it has been changed", async () => {
    const ruleText = await frameworkRuleText();
    const edited = ruleText.replace(/^(\s*)"([a-z][a-z -]+)",$/m, `$1"$2 ${FLAGGED}",`);
    expect(edited).not.toBe(ruleText);
    const root = await project({ ".output/server/index.mjs": edited });
    expect(evaluateOutput(root).status).toBe("review_required");
  });
});
