import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error The script is plain JavaScript shared with the deploy verification scripts.
import { extractSpecifiers, findUnresolvedRuntimeImports, formatUnresolvedImports } from "../scripts/lib/function-runtime-imports.mjs";

async function write(root: string, relative: string, content: string): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

// A function shaped like the Vercel output: a payload module that holds a compiled page as a string, and a
// node_modules folder that holds the framework package.
async function functionWith(options: { fontaine: boolean; fontsImports?: string }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fn-imports-"));
  await write(root, "index.mjs", 'import { handler } from "./chunks/handler.mjs";\nexport default handler;\n');
  await write(root, "chunks/handler.mjs", "export const handler = () => 1;\n");
  await write(
    root,
    ".resux/server/m0.mjs",
    `export default "import { googleFont } from \\"resuxjs/fonts\\";\\nexport default { setup() { return googleFont } }";\n`,
  );
  await write(
    root,
    "node_modules/resuxjs/package.json",
    JSON.stringify({ name: "resuxjs", type: "module", exports: { "./fonts": { import: "./dist/fonts/index.js" } } }),
  );
  await write(
    root,
    "node_modules/resuxjs/dist/fonts/index.js",
    options.fontsImports ?? 'import { createFontaine } from "fontaine";\nimport { helper } from "./helper.js";\nexport const googleFont = () => createFontaine(helper);\n',
  );
  await write(root, "node_modules/resuxjs/dist/fonts/helper.js", "export const helper = 1;\n");
  if (options.fontaine) {
    await write(root, "node_modules/fontaine/package.json", JSON.stringify({ name: "fontaine", main: "index.js" }));
    await write(root, "node_modules/fontaine/index.js", "export const createFontaine = () => 1;\n");
  }
  return root;
}

describe("serverless function runtime imports", () => {
  it("reads imports out of a compiled page that lives inside a string", () => {
    const found = extractSpecifiers('const page = "import { a } from \\"resuxjs/fonts\\"; import \\"side-effect\\";";');
    expect([...found.static].sort()).toEqual(["resuxjs/fonts", "side-effect"]);
  });

  it("does not read the bundler's own output, which holds import-like text in comments and strings", async () => {
    const root = await functionWith({ fontaine: true });
    await write(root, "index.mjs", '// import mod from "mod"\nconst docs = "import x from \\"x\\"";\nexport default docs;\n');
    expect(await findUnresolvedRuntimeImports(root)).toEqual([]);
  });

  it("ignores relative paths and Node built-ins", () => {
    const found = extractSpecifiers('import a from "./a.js"; import fs from "node:fs"; import path from "path"; import b from "b";');
    expect([...found.static]).toEqual(["b"]);
  });

  it("fails and names the package when a subpath import reaches a library the function does not contain", async () => {
    const root = await functionWith({ fontaine: false });
    const problems = await findUnresolvedRuntimeImports(root);
    expect(problems.map((problem: { specifier: string }) => problem.specifier)).toEqual(["fontaine"]);
    expect(problems[0].from).toBe("node_modules/resuxjs/dist/fonts/index.js");
    expect(formatUnresolvedImports("vercel function", problems)).toContain("fontaine");
  });

  it("passes when every library on the path is in the function", async () => {
    const root = await functionWith({ fontaine: true });
    expect(await findUnresolvedRuntimeImports(root)).toEqual([]);
  });

  it("fails when the page imports a package the function does not contain at all", async () => {
    const root = await functionWith({ fontaine: true });
    await write(root, ".resux/server/m1.mjs", 'export default "import x from \\"left-pad\\";";\n');
    const problems = await findUnresolvedRuntimeImports(root);
    expect(problems.map((problem: { specifier: string }) => problem.specifier)).toEqual(["left-pad"]);
  });

  it("does not hold a dependency's lazy import() to the check", async () => {
    const root = await functionWith({
      fontaine: false,
      fontsImports: 'export const googleFont = async () => (await import("fontaine")).createFontaine();\n',
    });
    expect(await findUnresolvedRuntimeImports(root)).toEqual([]);
  });

  it("fails when a page module imports a package lazily and it is missing", async () => {
    const root = await functionWith({ fontaine: true });
    await write(root, ".resux/server/lazy.mjs", 'export const load = () => import("missing-lib");\n');
    const problems = await findUnresolvedRuntimeImports(root);
    expect(problems.map((problem: { specifier: string }) => problem.specifier)).toEqual(["missing-lib"]);
  });

  it("resolves a package the way Node does when it lists browser files before its node conditions", async () => {
    const root = await functionWith({ fontaine: true });
    await write(root, ".resux/server/m2.mjs", 'export default "import { hash } from \\"uncrypto\\";";\n');
    await write(
      root,
      "node_modules/uncrypto/package.json",
      JSON.stringify({
        name: "uncrypto",
        type: "module",
        exports: {
          ".": {
            browser: "./dist/crypto.web.mjs",
            worker: "./dist/crypto.web.mjs",
            node: { require: "./dist/crypto.node.cjs", import: "./dist/crypto.node.mjs" },
            require: "./dist/crypto.web.cjs",
            import: "./dist/crypto.web.mjs",
          },
        },
      }),
    );
    await write(root, "node_modules/uncrypto/dist/crypto.node.mjs", "export const hash = () => 1;\n");
    expect(await findUnresolvedRuntimeImports(root)).toEqual([]);
  });

});
