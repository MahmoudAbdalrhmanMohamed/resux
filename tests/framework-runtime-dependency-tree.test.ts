import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensureResuxFrameworkRuntime } from "../src/deploy/framework-runtime.js";
import { collectRuntimeEntryDependencyNames } from "../src/deploy/runtime-dependencies.js";

async function write(file: string, content: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content, "utf8");
}

async function exists(file: string): Promise<boolean> {
  try {
    await readFile(file);
    return true;
  } catch {
    return false;
  }
}

async function makeTemp(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
}

// A monorepo shape: the framework package lives outside the app and npm links it into node_modules.
async function scaffoldMonorepoApp(): Promise<{ appRoot: string; packageRoot: string }> {
  const workspace = await makeTemp("resux-runtime-tree");
  const packageRoot = path.join(workspace, "framework");
  const appRoot = path.join(workspace, "app");

  await write(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "resuxjs",
      version: "1.0.0",
      type: "module",
      exports: { ".": "./dist/index.js", "./package.json": "./package.json", "./runtime": "./dist/runtime/index.js" },
      dependencies: { fontaine: "1.0.0", h3: "1.0.0", typescript: "1.0.0" },
      deploy: { buildOnlyDependencies: ["fontaine", "typescript"] },
    }, null, 2),
  );
  await write(
    path.join(packageRoot, "dist", "runtime", "index.js"),
    [
      'import { createApp } from "h3";',
      'import "typescript";',
      'import { helper } from "./helper.js";',
      "export const runtime = createApp;",
      "export const helperValue = helper;",
      'export const lazyFonts = () => import("fontaine");',
      "",
    ].join("\n"),
  );
  await write(
    path.join(packageRoot, "dist", "runtime", "helper.js"),
    'export const helper = () => "helper";\n',
  );

  await write(
    path.join(appRoot, "package.json"),
    JSON.stringify({ name: "app", private: true, type: "module" }, null, 2),
  );
  await mkdir(path.join(appRoot, "node_modules"), { recursive: true });
  await symlink(packageRoot, path.join(appRoot, "node_modules", "resuxjs"), "dir");

  // npm hoists the framework's dependencies into the app, as it does for a real install.
  await write(
    path.join(appRoot, "node_modules", "h3", "package.json"),
    JSON.stringify({ name: "h3", version: "1.0.0", type: "module", exports: "./index.mjs", dependencies: { uncrypto: "1.0.0" } }, null, 2),
  );
  await write(
    path.join(appRoot, "node_modules", "h3", "index.mjs"),
    'import { hash } from "uncrypto";\nexport const createApp = () => hash;\n',
  );
  await write(
    path.join(appRoot, "node_modules", "uncrypto", "package.json"),
    JSON.stringify({ name: "uncrypto", version: "1.0.0", type: "module", exports: "./index.mjs" }, null, 2),
  );
  await write(path.join(appRoot, "node_modules", "uncrypto", "index.mjs"), "export const hash = () => 1;\n");
  await write(
    path.join(appRoot, "node_modules", "typescript", "package.json"),
    JSON.stringify({ name: "typescript", version: "1.0.0", main: "index.js" }, null, 2),
  );
  await write(path.join(appRoot, "node_modules", "typescript", "index.js"), "module.exports = {};\n");
  await write(
    path.join(appRoot, "node_modules", "fontaine", "package.json"),
    JSON.stringify({ name: "fontaine", version: "1.0.0", type: "module", exports: "./index.mjs" }, null, 2),
  );
  await write(path.join(appRoot, "node_modules", "fontaine", "index.mjs"), "export const createFontaine = () => 1;\n");

  return { appRoot, packageRoot };
}

describe("framework runtime dependency tree", () => {
  it("collects the packages a runtime entry reaches through static imports and skips lazy ones", async () => {
    const { packageRoot } = await scaffoldMonorepoApp();
    const names = await collectRuntimeEntryDependencyNames(
      path.join(packageRoot, "dist", "runtime", "index.js"),
    );
    expect(names).toEqual(["h3", "typescript"]);
  });

  it("copies the runtime's dependency tree into a function for a symlinked framework install", async () => {
    const { appRoot } = await scaffoldMonorepoApp();
    const functionRoot = path.join(appRoot, ".vercel", "output", "functions", "[...].func");
    await mkdir(functionRoot, { recursive: true });

    await ensureResuxFrameworkRuntime(appRoot, [functionRoot]);

    expect(await exists(path.join(functionRoot, "node_modules", "resuxjs", "dist", "runtime", "index.js"))).toBe(true);
    expect(await exists(path.join(functionRoot, "node_modules", "h3", "package.json"))).toBe(true);
    expect(await exists(path.join(functionRoot, "node_modules", "uncrypto", "package.json"))).toBe(true);
    expect(await exists(path.join(functionRoot, "node_modules", "typescript", "package.json"))).toBe(false);
    expect(await exists(path.join(functionRoot, "node_modules", "fontaine", "package.json"))).toBe(false);
  });
});
describe("the framework install this copies from", () => {
  it("finds an install whose exports exposes neither ./package.json nor a root entry", async () => {
    // The shape sharp's platform packages have, and a package can have: "exports" lists subpaths and nothing else, so
    // neither `resuxjs/package.json` nor `resuxjs` resolves. This step had its own require and its own entry walk, so it
    // threw where every other reader of an install finds it through the directory Node would look in.
    const { appRoot, packageRoot } = await scaffoldMonorepoApp();
    const manifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8")) as Record<string, unknown>;
    await writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({ ...manifest, exports: { "./runtime": "./dist/runtime/index.js" } }, null, 2),
      "utf8",
    );
    const functionRoot = path.join(appRoot, ".vercel", "output", "functions", "[...].func");
    await mkdir(functionRoot, { recursive: true });

    await ensureResuxFrameworkRuntime(appRoot, [functionRoot]);

    expect(await exists(path.join(functionRoot, "node_modules", "resuxjs", "dist", "runtime", "index.js"))).toBe(true);
  });

  it("says which package it could not find, instead of surfacing a resolver error", async () => {
    const { appRoot } = await scaffoldMonorepoApp();
    await rm(path.join(appRoot, "node_modules", "resuxjs"), { force: true });
    const functionRoot = path.join(appRoot, ".vercel", "output", "functions", "[...].func");
    await mkdir(functionRoot, { recursive: true });

    await expect(ensureResuxFrameworkRuntime(appRoot, [functionRoot])).rejects.toThrow(
      /could not find "resuxjs" installed from/,
    );
  });
});

describe("a dependency that lives only in the framework's own node_modules", () => {
  it("is found from the framework anchor, which is the layout that started this", async () => {
    // pnpm keeps a framework's dependencies inside the framework's own node_modules, not beside the app. The copy ladder
    // walks a package's dependencies from two anchors - the app root and the framework's own directory - and this is the
    // case only the second one answers. Dropping the framework anchor for symmetry would close a duplicate by opening
    // this hole again.
    const { appRoot, packageRoot } = await scaffoldMonorepoApp();
    for (const name of ["h3", "uncrypto"]) {
      await mkdir(path.join(packageRoot, "node_modules"), { recursive: true });
      await cp(path.join(appRoot, "node_modules", name), path.join(packageRoot, "node_modules", name), { recursive: true });
      await rm(path.join(appRoot, "node_modules", name), { recursive: true, force: true });
    }
    const functionRoot = path.join(appRoot, ".vercel", "output", "functions", "[...].func");
    await mkdir(functionRoot, { recursive: true });

    await ensureResuxFrameworkRuntime(appRoot, [functionRoot]);

    expect(await exists(path.join(functionRoot, "node_modules", "h3", "package.json"))).toBe(true);
    expect(await exists(path.join(functionRoot, "node_modules", "uncrypto", "package.json"))).toBe(true);
  });
});
