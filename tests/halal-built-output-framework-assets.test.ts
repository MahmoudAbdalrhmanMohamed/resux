import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isFrameworkGeneratedAsset, scanBuiltOutputParts, withoutFrameworkGeneratedFindings } from "../src/halal-core/scanner/scanBuiltOutput.js";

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
    // The project's own files under the same root stay app code.
    expect(isFrameworkGeneratedAsset(".output/public/__resux/plugins/checkout.mjs")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/island.css")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/app.js")).toBe(false);
  });

  it("drops a finding from the framework's runtime and keeps one from the project's own file", () => {
    // The filter is pinned here rather than through a fixture: the built-output pass runs with the construct check off,
    // so no fixture produces a construct finding, and deleting the filter would leave every other case green.
    const findings = [
      { file: ".output/public/__resux/chunks/runtime-client-DFf6zzdI.mjs", construct: "[a,b].join(` `)", snippet: "x" },
      { file: ".output/public/__resux/plugins/checkout.mjs", construct: "[a,b].join(` `)", snippet: "y" },
    ];
    const kept = withoutFrameworkGeneratedFindings(findings);
    expect(kept).toHaveLength(1);
    expect(kept[0].file).toContain("plugins/checkout.mjs");
  });
});
