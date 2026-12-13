import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { stubClientOnlyPackageImports } from "../src/compiler/index.js";

// packages.clientOnly promised the package never runs on the server. The stub pass only understood a plain named
// import: `import thing, * as ns from "pkg"` fell through to a generic branch and emitted
// `const thing * as ns = __rxClientOnlyStub();`, a syntax error in the user's build, and a bare import, an
// export-from, an export-star and a dynamic import were not recognised at all, so the package still reached the server
// while the feature said it did not. Every form is checked here twice: the stub output has to parse and evaluate, and
// it has to name the package nowhere.

const roots: string[] = [];

afterAll(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** Imports the generated module, which throws a SyntaxError when the stub output does not parse. */
async function evaluates(source: string): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-stub-forms-"));
  roots.push(dir);
  const file = path.join(dir, "module.mjs");
  await writeFile(file, source, "utf8");
  await import(pathToFileURL(file).href);
}

function expectPackageGone(out: string, specifier: string): void {
  expect(out).not.toContain(`from "${specifier}"`);
  expect(out).not.toContain(`from '${specifier}'`);
  expect(out).not.toContain(`import("${specifier}")`);
  expect(out).not.toContain(`import('${specifier}')`);
  expect(out).toContain("__rxClientOnlyStub");
}

describe("stubClientOnlyPackageImports across import forms", () => {
  it("binds a default and a namespace from one import", async () => {
    const out = stubClientOnlyPackageImports(
      'import thing, * as ns from "rx-pkg";\nconst shown = [thing, ns];\n',
      ["rx-pkg"],
    );
    expectPackageGone(out, "rx-pkg");
    expect(out).toContain("const thing = __rxClientOnlyStub();");
    expect(out).toContain("const ns = __rxClientOnlyStub();");
    expect(out).not.toContain("* as ns =");
    await evaluates(out);
  });

  it("binds a default and named bindings from one import", async () => {
    const out = stubClientOnlyPackageImports(
      'import thing, { marker as label } from "rx-pkg";\nconst shown = [thing, label];\n',
      ["rx-pkg"],
    );
    expectPackageGone(out, "rx-pkg");
    expect(out).toContain("const { marker: label } = __rxClientOnlyStub();");
    expect(out).toContain("const thing = __rxClientOnlyStub();");
    await evaluates(out);
  });

  it("drops a side-effect import instead of running the package", async () => {
    const out = stubClientOnlyPackageImports('import "rx-pkg";\nconst after = 1;\n', ["rx-pkg"]);
    expectPackageGone(out, "rx-pkg");
    expect(out).not.toContain('import "rx-pkg"');
    expect(out).toContain("const after = 1;");
    await evaluates(out);
  });

  it("keeps the export surface of a named re-export", async () => {
    const out = stubClientOnlyPackageImports('export { marker, other as renamed } from "rx-pkg";\n', ["rx-pkg"]);
    expectPackageGone(out, "rx-pkg");
    expect(out).toContain("const { marker, other: renamed } = __rxClientOnlyStub();");
    expect(out).toContain("export { marker, renamed };");
    await evaluates(out);
  });

  it("keeps a default re-export as the default export", async () => {
    const out = stubClientOnlyPackageImports('export { default } from "rx-pkg";\n', ["rx-pkg"]);
    expectPackageGone(out, "rx-pkg");
    await evaluates(out);
  });

  it("drops an export-star, which names nothing to bind", async () => {
    const out = stubClientOnlyPackageImports('export * from "rx-pkg";\nconst after = 1;\n', ["rx-pkg"]);
    expectPackageGone(out, "rx-pkg");
    expect(out).not.toContain("export * from");
    expect(out).toContain("const after = 1;");
    await evaluates(out);
  });

  it("resolves a dynamic import to the stub instead of loading the package", async () => {
    const out = stubClientOnlyPackageImports('const mod = await import("rx-pkg");\nexport const marker = mod.marker;\n', [
      "rx-pkg",
    ]);
    expectPackageGone(out, "rx-pkg");
    expect(out).toContain("await Promise.resolve(__rxClientOnlyStub())");
    await evaluates(out);
  });

  it("stubs a subpath of a clientOnly package and leaves other packages alone", async () => {
    const out = stubClientOnlyPackageImports(
      'import { a } from "rx-pkg/sub";\nimport { b } from "node:path";\n',
      ["rx-pkg"],
    );
    expect(out).toContain('from "node:path"');
    expect(out).not.toContain('from "rx-pkg/sub"');
    expect(out).toContain("const { a } = __rxClientOnlyStub();");
    await evaluates(out);
  });

  it("leaves a type-only import alone", () => {
    const source = 'import type { Props } from "rx-pkg";\n';
    expect(stubClientOnlyPackageImports(source, ["rx-pkg"])).toBe(source);
  });
});
