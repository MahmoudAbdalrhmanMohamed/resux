import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanBuiltOutputParts, withoutFrameworkGeneratedFindings } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { isFrameworkGeneratedAsset } from "../src/halal-core/scanner/frameworkAssets.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// The built-output pass reviews generated code. The framework's own client runtime is generated code the project did
// not write: a joined array in it cannot be answered by a review of the project's content, and a developer whose build
// stops on it has nothing to fix. A real build stopped exactly there, on
// `[hc(gc(e,"href"),t),n===null?"-":n,...].join(" ")` in runtime-client-DFf6zzdI.mjs, with category general_harm.
const UNFOLDABLE = "const s=[hc(gc(e,`href`),t),n===null?`-`:n,gc(e,`integrity`)||``].join(` `);\n";
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function appWith(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-built-output-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "built-output", private: true, type: "module" }));
  for (const [relative, contents] of Object.entries(files)) {
    const file = path.join(root, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, "utf8");
  }
  return root;
}

describe("the built-output pass and the framework's own runtime", () => {
  it("does not review the framework's generated client runtime", async () => {
    const root = await appWith({
      ".output/public/__resux/runtime-client-DFf6zzdI.mjs": UNFOLDABLE,
      ".output/public/__resux/runtime/index.aB3dK9mQ.mjs": UNFOLDABLE,
    });
    const scan = scanBuiltOutputParts(root, path.join(root, ".resux"));
    expect(scan.analyzerFindings).toEqual([]);
  });

  it("covers the paths a real build writes, and nothing else", () => {
    // A real build writes the runtime one directory down: `public/__resux/chunks/runtime-client-<hash>.mjs` (186 KB in
    // the app that failed) and `public/__resux/runtime/runtime-client.<hash>.mjs`. An earlier check only matched the
    // `__resux/` root, which no build produces.
    expect(isFrameworkGeneratedAsset(".output/public/__resux/chunks/runtime-client-DFf6zzdI.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/runtime/runtime-client.0a1b2c3d4e.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/runtime/index.aB3dK9mQ.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/runtime-client-DFf6zzdI.mjs")).toBe(true);
    // The deploy target decides the directory above `__resux/`: vercel copies the same files to
    // `.vercel/output/static/__resux/` and netlify to `dist/__resux/`, so a recogniser keyed on `public/` went blind on
    // both providers and reviewed the framework's own runtime as if the project had written it.
    expect(isFrameworkGeneratedAsset(".vercel/output/static/__resux/chunks/runtime-client-DFf6zzdI.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".vercel/output/static/__resux/runtime/runtime-client.0a1b2c3d4e.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset("dist/__resux/chunks/runtime-client-DFf6zzdI.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset("dist/__resux/runtime/index.aB3dK9mQ.mjs")).toBe(true);
    // A project's own file beside them is still app code, on every layout.
    expect(isFrameworkGeneratedAsset(".vercel/output/static/__resux/plugins/checkout.mjs")).toBe(false);
    expect(isFrameworkGeneratedAsset("dist/__resux/island.css")).toBe(false);
    expect(isFrameworkGeneratedAsset("dist/app.js")).toBe(false);
    // The project's own files under the same root stay app code.
    expect(isFrameworkGeneratedAsset(".output/public/__resux/plugins/checkout.mjs")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/island.css")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/app.js")).toBe(false);
  });

  it("drops a finding from the framework's runtime and keeps one from the project's own file", () => {
    const findings = [
      { file: ".output/public/__resux/chunks/runtime-client-DFf6zzdI.mjs", construct: "[a,b].join(` `)", snippet: "x" },
      { file: ".output/public/__resux/plugins/checkout.mjs", construct: "[a,b].join(` `)", snippet: "y" },
    ];
    const kept = withoutFrameworkGeneratedFindings(findings);
    expect(kept).toHaveLength(1);
    expect(kept[0].file).toContain("plugins/checkout.mjs");
  });
});

// The pass that actually produced the finding that refused a fresh build is the project-source scan, not the built-output
// one: the built-output pass runs with the construct check off, so it cannot report a joined array at all. The source
// scan reads the project's public folder, and a runtime client sitting there is framework code.
const JOIN = "const s=[hc(gc(e,`href`),t),n===null?`-`:n,gc(e,`integrity`)||``].join(` `);\n";

async function projectWith(relativePath: string, contents: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-source-scan-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "source-scan", private: true, type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>served</main></template>");
  const file = path.join(root, relativePath);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents, "utf8");
  return root;
}

function verdictFor(root: string) {
  return evaluateRules(scanProject(root) as never, {});
}

describe("the project-source scan and the framework's own runtime", () => {
  it("does not review the framework runtime left in the project's public folder", async () => {
    // This exact shape refused a fresh build: review_required, general_harm, "an array joined into text ... in
    // runtime-client-<hash>.mjs".
    const root = await projectWith("public/__resux/chunks/runtime-client-DFf6zzdI.mjs", JOIN);
    expect(verdictFor(root).status).toBe("allowed");
  });

  it("still reviews a joined array in a file the project owns under the same folder", async () => {
    const root = await projectWith("public/__resux/plugins/checkout.mjs", JOIN);
    const report = verdictFor(root);
    expect(report.status).toBe("review_required");
    expect(report.categories).toContain("general_harm");
  });
});
