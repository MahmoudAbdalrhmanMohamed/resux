import { mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { formatFrameworkSymlinkWarning, resolveFrameworkInstallShape } from "../src/cli.ts";

async function writeAppPackage(appRoot: string): Promise<void> {
  await writeFile(
    path.join(appRoot, "package.json"),
    JSON.stringify({ name: "symlinked-app", private: true, type: "module" }),
  );
}

describe("framework install shape", () => {
  it("flags a framework resolved through a symlink, which Nitro would bundle instead of importing", async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-symlinked-framework-"));
    await writeAppPackage(appRoot);
    await mkdir(path.join(appRoot, "node_modules"), { recursive: true });
    // The framework repository itself: it exports ./package.json, like the published package does.
    const checkout = await realpath(process.cwd());
    await symlink(checkout, path.join(appRoot, "node_modules", "resuxjs"), "dir");

    const shape = resolveFrameworkInstallShape(appRoot);

    expect(shape?.outsideNodeModules).toBe(true);
    expect(shape?.packageRoot).toBe(checkout);
    const warning = formatFrameworkSymlinkWarning(shape!);
    expect(warning).toContain("install-links");
    expect(warning).toContain("npm pack");
    expect(warning).toContain(checkout);
  });

  it("stays quiet when the framework sits inside node_modules", async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-installed-framework-"));
    await writeAppPackage(appRoot);
    const packageRoot = path.join(appRoot, "node_modules", "resuxjs");
    await mkdir(packageRoot, { recursive: true });
    await writeFile(
      path.join(packageRoot, "package.json"),
      JSON.stringify({
        name: "resuxjs",
        version: "0.0.0",
        exports: { ".": "./index.js", "./package.json": "./package.json" },
      }),
    );
    await writeFile(path.join(packageRoot, "index.js"), "export default 1;\n");

    const shape = resolveFrameworkInstallShape(appRoot);

    expect(shape?.outsideNodeModules).toBe(false);
  });

  it("warns from every command that runs the Nitro build or serves its output", async () => {
    const cli = await readFile(path.join(process.cwd(), "src", "cli.ts"), "utf8");
    const call = "warnOnSymlinkedFramework(appRoot);";
    // build, dev, and the shared preview/start branch.
    expect(cli.split(call).length - 1).toBe(3);
    for (const header of [
      'if (command === "build") {',
      '} else if (command === "dev") {',
      '} else if (command === "preview" || command === "start") {',
    ]) {
      const start = cli.indexOf(header);
      expect(start, header).toBeGreaterThan(-1);
      const next = cli.indexOf("} else if (", start + header.length);
      const body = cli.slice(start, next === -1 ? undefined : next);
      expect(body, header).toContain(call);
    }
  });

  it("stays quiet when resuxjs cannot be resolved from the app at all", async () => {
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-no-framework-"));
    await writeAppPackage(appRoot);

    expect(resolveFrameworkInstallShape(appRoot)).toBeNull();
  });
});
