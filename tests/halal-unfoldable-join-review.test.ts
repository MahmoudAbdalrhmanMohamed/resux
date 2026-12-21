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
    // The path relative to the project root, not the entry name. The bare name was the defect: a finding that said
    // "index.mjs" with no directory sent three people looking at the wrong file for an hour while the hit sat in a build
    // directory nobody could name. Asserting "builder.ts" here would pin that defect as the expected value.
    expect(findings[0]!.file).toBe("pages/builder.ts");
    expect(findings[0]!.construct).toContain("joined into text");
    // The message has to name the element and the way out: a developer reading the build failure is being asked to
    // change a line of their code, and "there is a value I cannot compute" does not say which one or what to do.
    expect(findings[0]!.construct).toContain("is not a build-time constant");
    expect(findings[0]!.construct).toContain("clears this finding without a review approval");
    expect(report.status).toBe("review_required");
    expect(JSON.stringify(report)).toContain("pages/builder.ts");
  }, 30_000);

  it("stays quiet when every item is a literal, because the fold already scanned it", async () => {
    const { findings } = await statusFor(
      'const parts = ["on", "li", "ne-", "ca", "si", "no"];\nexport const w = parts.join("");\n',
    );

    expect(findings.length).toBe(0);
  }, 30_000);

  // The false positive that made the showcase unbuildable: a pixel loop joining typed-array elements. Nothing there can
  // carry text, and requiring a signed review for it teaches people to approve without reading, which is worse than the
  // gap the rule closes.
  it("stays quiet when the joined values are provably numbers", async () => {
    const pixelLoop = await statusFor(
      "export function pixel(d: Uint8Array, i: number) { return [d[i], d[i + 1], d[i + 2]].join(','); }\n",
    );
    expect(pixelLoop.findings).toEqual([]);
    expect(pixelLoop.report.status).not.toBe("review_required");

    const numericArray = await statusFor(
      "export function pair(values: number[]) { const a = values[0]; return [a, 7, 255].join(''); }\n",
    );
    expect(numericArray.findings).toEqual([]);

    // The shape that made the showcase unbuildable, in plain JavaScript with no types: getImageData(...).data is a
    // Uint8ClampedArray by specification, so the join over three of its elements cannot carry text.
    const imageData = await statusFor(
      "export function key(ctx) { const d = ctx.getImageData(0, 0, 4, 4).data; const k = [d[0], d[1], d[2]].join(','); return k; }\n",
    );
    expect(imageData.findings).toEqual([]);

    const untyped = await statusFor(
      "export function shape(values: Uint8Array) { const copy = Array.from(values); return [copy[0], 'x'].join(''); }\n",
    );
    // Array.from is not a typed array, so the scan cannot type it: this one still asks.
    expect(untyped.findings.length).toBeGreaterThan(0);
  }, 30_000);
});
