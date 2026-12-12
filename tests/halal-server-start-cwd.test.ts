import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createResuxNodeHandler } from "../src/cli.ts";
import { enforceBuildGuard } from "../src/halal-core/enforce.js";

// A production server started from anywhere but the app root refused to start: `createResuxNodeHandler` derived the app
// root and the build directory from `process.cwd()`, so a host that starts `.output/server/index.mjs` by absolute path,
// from a supervisor's directory or from a container WORKDIR read `/` (or wherever) as the app, looked for
// `halal-report.json` there, and rejected the start over a report that was present in its own build directory.
const roots: string[] = [];
const originalCwd = process.cwd();

afterEach(async () => {
  process.chdir(originalCwd);
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** A project that a build has written a report for, plus the deployment layout a packed install has. */
async function deployedApp(): Promise<{ appRoot: string; moduleDir: string; elsewhere: string }> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-start-cwd-"));
  roots.push(appRoot);
  await mkdir(path.join(appRoot, "pages"), { recursive: true });
  await writeFile(path.join(appRoot, "package.json"), JSON.stringify({ name: "start-cwd", private: true, type: "module" }));
  await writeFile(path.join(appRoot, "pages", "index.vue"), "<template><main>served</main></template>");
  await mkdir(path.join(appRoot, ".resux"), { recursive: true });
  // The build guard writes the report a start reads.
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await enforceBuildGuard(appRoot, path.join(appRoot, ".resux"));
  // The layout of a deployment: the framework installed under the app, the output beside it.
  const moduleDir = path.join(appRoot, "node_modules", "resuxjs", "dist");
  await mkdir(moduleDir, { recursive: true });
  await mkdir(path.join(appRoot, ".output", "server", "chunks", "raw"), { recursive: true });
  await writeFile(path.join(appRoot, ".output", "server", "index.mjs"), "// bundle\n", "utf8");
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), "resux-elsewhere-"));
  roots.push(elsewhere);
  return { appRoot, moduleDir, elsewhere };
}

describe("a production server started outside its app root", () => {
  it("starts, because the app root comes from the module and not from the working directory", async () => {
    const { moduleDir, elsewhere } = await deployedApp();
    const codes: number[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    process.chdir(elsewhere);
    const handler = createResuxNodeHandler({ moduleDir });

    expect(typeof handler).toBe("function");
    expect(codes).toEqual([]);
    expect(errors.join("\n")).not.toContain("report file is missing");
  });

  it("still refuses when the report really is absent from the app's own build directory", async () => {
    const { appRoot, moduleDir, elsewhere } = await deployedApp();
    await rm(path.join(appRoot, ".resux", "halal-report.json"), { force: true });
    const codes: number[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation(() => {});

    process.chdir(elsewhere);
    expect(() => createResuxNodeHandler({ moduleDir })).toThrow(/^exit 1$/);
    expect(codes).toEqual([1]);
  });
});
