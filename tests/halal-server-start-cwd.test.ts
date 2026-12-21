import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createResuxNodeHandler } from "../src/cli.ts";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";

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

/**
 * A project that builds into its own directory. The bundle lands in the configured build dir (Nitro writes where
 * `buildDir` says), the report the build writes lands there too, and the compiled config beside it names that directory.
 */
async function appWithConfiguredBuildDir(): Promise<{ appRoot: string; moduleDir: string; elsewhere: string }> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-start-builddir-"));
  roots.push(appRoot);
  await writeFile(path.join(appRoot, "package.json"), JSON.stringify({ name: "start-builddir", private: true, type: "module" }));
  await writeFile(path.join(appRoot, "resux.config.ts"), 'export default { buildDir: ".build-out" };\n');
  await mkdir(path.join(appRoot, ".build-out", "server", "chunks", "raw"), { recursive: true });
  await writeFile(path.join(appRoot, ".build-out", "server", "index.mjs"), "// bundle\n", "utf8");
  await writeFile(
    path.join(appRoot, ".build-out", "server", "chunks", "raw", "config.mjs"),
    'export default {"buildDir":".build-out"};\n',
    "utf8",
  );
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await enforceBuildGuard(appRoot, path.join(appRoot, ".build-out"));
  const moduleDir = path.join(appRoot, "node_modules", "resuxjs", "dist");
  await mkdir(moduleDir, { recursive: true });
  const elsewhere = await mkdtemp(path.join(os.tmpdir(), "resux-elsewhere-"));
  roots.push(elsewhere);
  return { appRoot, moduleDir, elsewhere };
}

function silentExit(): number[] {
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "error").mockImplementation(() => {});
  return codes;
}

describe("a project that builds into its own directory", () => {
  it("starts from the app root, with the report in the directory the project configured", async () => {
    // buildDir: ".build-out" puts halal-report.json in .build-out, not in .resux. A direct start of the bundle looked in
    // .resux and refused an app whose report was sitting in the build output it was running from.
    const { appRoot, moduleDir } = await appWithConfiguredBuildDir();
    const codes = silentExit();

    process.chdir(appRoot);
    const handler = createResuxNodeHandler({ moduleDir });

    expect(typeof handler).toBe("function");
    expect(codes).toEqual([]);
  });

  it("starts when the module sits inside that build output, started from another directory", async () => {
    const { appRoot, elsewhere } = await appWithConfiguredBuildDir();
    const codes = silentExit();

    process.chdir(elsewhere);
    const handler = createResuxNodeHandler({ moduleDir: path.join(appRoot, ".build-out", "server") });

    expect(typeof handler).toBe("function");
    expect(codes).toEqual([]);
  });

  it("still refuses when the configured build directory has no report", async () => {
    const { appRoot, moduleDir } = await appWithConfiguredBuildDir();
    await rm(path.join(appRoot, ".build-out", "halal-report.json"), { force: true });
    const codes = silentExit();

    process.chdir(appRoot);
    expect(() => createResuxNodeHandler({ moduleDir })).toThrow(/^exit 1$/);
    expect(codes).toEqual([1]);
  });
});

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
