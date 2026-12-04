import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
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
