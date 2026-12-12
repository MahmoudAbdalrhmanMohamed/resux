import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isFrameworkGeneratedAsset, scanBuiltOutputParts } from "../src/halal-core/scanner/scanBuiltOutput.js";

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

  it("keeps the exemption to the framework's own files", () => {
    // `__resux/` also carries files the project's own modules and islands produce. Those stay app code.
    expect(isFrameworkGeneratedAsset(".output/public/__resux/runtime-client-DFf6zzdI.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/runtime/index.aB3dK9mQ.mjs")).toBe(true);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/plugins/checkout.mjs")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/__resux/island.css")).toBe(false);
    expect(isFrameworkGeneratedAsset(".output/public/app.js")).toBe(false);
  });
});
