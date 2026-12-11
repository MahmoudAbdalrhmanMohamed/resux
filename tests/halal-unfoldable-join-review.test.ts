import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// An array joined into text is folded and scanned when every item is a literal, so ["on","li","ne-","ca","si","no"]
// .join("") is caught. One run-time item defeats the fold, and then nothing matched and the file scanned clean: the
// scanner could not compute the text and reported the absence of a match as the absence of a problem. The construct is
// now a review finding naming the file.
//
// The case that matters is the second shape below, the const one: the inline literal was the case I imagined, and
// `const parts = [a, "li", ...]; parts.join("")` is how it is actually written. The first version of the fix only
// handled the inline array and the test caught it with zero findings.

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function statusFor(source: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-unfoldable-join-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "join", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>\n");
  await writeFile(path.join(root, "pages", "builder.ts"), source);
  const scanned = scanProject(root);
  const report = evaluateRules({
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
  }, {});
  return { report, findings: scanned.dynamicFindings };
}

describe("an array joined with a value the scanner cannot compute", () => {
  it("becomes a review finding naming the file", async () => {
    const { report, findings } = await statusFor(
      'export function build(a: string) { const parts = [a, "li", "ne-", "ca", "si", "no"]; return parts.join(""); }\n',
    );

    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0]!.file).toBe("builder.ts");
    expect(findings[0]!.construct).toContain("joined into text");
    expect(report.status).toBe("review_required");
    expect(JSON.stringify(report)).toContain("builder.ts");
  }, 30_000);

  it("stays quiet when every item is a literal, because the fold already scanned it", async () => {
    const { findings } = await statusFor(
      'const parts = ["on", "li", "ne-", "ca", "si", "no"];\nexport const w = parts.join("");\n',
    );

    expect(findings.length).toBe(0);
  }, 30_000);
});
