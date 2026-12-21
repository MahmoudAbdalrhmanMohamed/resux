import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadMainResuxConfig, loadProjectPolicy } from "../src/halal-core/config.js";
import { enforceBuildGuard } from "../src/halal-core/build-guards.js";

// The halal gate's config load used to swallow every failure and return {}, so a project whose config could not be
// loaded was scanned on the defaults. The defaults are strict for content, but they are not the project's policy: a
// review-level category a project hardened to a hard block, plus a valid signed review approval, was blocked with
// the config loaded and passed with it unloadable. These cases hold both halves of the fix: an existing config that
// cannot be loaded must refuse, and a project that genuinely has no config must still get the defaults rather than
// a blanket refusal.

// Windows does not make a directory unwritable when it is chmod 0555; the mode bits only set the read-only attribute,
// which stops a write to a file, not the creation of one in the directory. A case whose premise is "nothing can be
// written next to the config" therefore holds nothing on Windows: it would pass whether or not the loader refuses to
// write, so it runs on POSIX only.
const posixOnly = it.skipIf(process.platform === "win32");

const roots: string[] = [];
const originalEnv = { ...process.env };

async function appRoot(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-halal-config-${name}-`));
  roots.push(root);
  return root;
}

/** Runs the build guard and reports the exit code it asked for, or null when the build continued. */
async function exitCodeFor(root: string): Promise<number | null> {
  const codes: number[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  const errors: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  });
  try {
    await enforceBuildGuard(root, path.join(root, ".resux"));
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  guardErrors = errors;
  return codes.length > 0 ? codes[0] : null;
}

let guardErrors: string[] = [];

beforeEach(() => {
  guardErrors = [];
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.env = { ...originalEnv };
  for (const root of roots.splice(0)) {
    // A read-only case restores the mode first so the cleanup can remove the tree.
    await chmod(root, 0o755).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

describe("a config that exists and cannot be loaded refuses instead of defaulting", () => {
  it("throws from the loader and names the file", async () => {
    const root = await appRoot("broken");
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['export default { projectName: "Broken" };', 'throw new Error("config exploded at import");', ""].join("\n"),
    );

    await expect(loadProjectPolicy(root)).rejects.toThrow(/Failed to load resux configuration at .*resux\.config\.ts/);
    await expect(loadProjectPolicy(root)).rejects.toThrow(/config exploded at import/);
  });

  it("stops the build guard for that reason and not another", async () => {
    const root = await appRoot("gate");
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['export default { projectName: "Broken" };', 'throw new Error("config exploded at import");', ""].join("\n"),
    );

    expect(await exitCodeFor(root)).toBe(1);
    expect(guardErrors.join("\n")).toMatch(/Halal configuration could not be loaded/);
    expect(guardErrors.join("\n")).toMatch(/config exploded at import/);
    // The gate names were swapped once: the dev guard said "Build failed" and the build guard said "Dev guard
    // failed", which no assertion noticed until it was pointed out. This one is pinned by name.
    expect(guardErrors.join("\n")).toMatch(/\[resux-halal-core\] Build failed:/);
    expect(guardErrors.join("\n")).not.toMatch(/Dev guard failed/);
  });
});

describe("a project with no config file still gets the defaults", () => {
  it("loads an empty policy rather than throwing", async () => {
    const root = await appRoot("none");
    await expect(loadMainResuxConfig(root)).resolves.toEqual({});
    await expect(loadProjectPolicy(root)).resolves.not.toThrow();
  });

  it("lets a build with no config continue, so the fix is not a blanket refusal", async () => {
    const root = await appRoot("none-gate");
    expect(await exitCodeFor(root)).toBeNull();
    expect(guardErrors.join("\n")).not.toMatch(/configuration could not be loaded/);
  });
});

describe("a read-only app root keeps its policy", () => {
  posixOnly("loads the project's own config when nothing can be written next to it", async () => {
    const root = await appRoot("readonly");
    await writeFile(
      path.join(root, "resux.config.ts"),
      ["export default {", '  projectName: "ReadOnlyApp",', "  halalAI: { strict: true }", "};", ""].join("\n"),
    );
    await chmod(root, 0o555);

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("ReadOnlyApp");
    expect(config.halalAI?.strict).toBe(true);
  });

  posixOnly("still lets an allowed build through with a read-only root", async () => {
    const root = await appRoot("readonly-gate");
    await writeFile(
      path.join(root, "resux.config.ts"),
      ["export default {", '  projectName: "ReadOnlyApp",', "  halalAI: { strict: true }", "};", ""].join("\n"),
    );
    // The guard writes its report into .resux, so that directory is created before the root goes read-only.
    await mkdir(path.join(root, ".resux"), { recursive: true });
    await chmod(root, 0o555);

    expect(await exitCodeFor(root)).toBeNull();
    expect(guardErrors.join("\n")).not.toMatch(/configuration could not be loaded/);
  });
});

describe("a writable app root keeps the project's own module resolution", () => {
  it("resolves a package hoisted above the app root, as a workspace install does", async () => {
    const parent = await appRoot("hoisted");
    const pkgDir = path.join(parent, "node_modules", "hoisted-dep");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "hoisted-dep", version: "1.0.0", type: "module", main: "index.mjs" }),
    );
    await writeFile(path.join(pkgDir, "index.mjs"), 'export default { projectName: "Hoisted" };\n');
    const app = path.join(parent, "app");
    await mkdir(app, { recursive: true });
    await writeFile(
      path.join(app, "resux.config.ts"),
      ['import dep from "hoisted-dep";', "export default dep;", ""].join("\n"),
    );

    const config = await loadMainResuxConfig(app);
    expect(config.projectName).toBe("Hoisted");
  });

  it("resolves a #imports subpath from the app's own package.json", async () => {
    const root = await appRoot("imports-map");
    await writeFile(
      path.join(root, "package.json"),
      JSON.stringify({ name: "probe-app", version: "0.0.0", type: "module", imports: { "#policy": "./policy.mjs" } }),
    );
    await writeFile(path.join(root, "policy.mjs"), 'export default { projectName: "Sibling" };\n');
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['import policy from "#policy";', "export default policy;", ""].join("\n"),
    );

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("Sibling");
  });

  it("resolves a specifier the config computes with import.meta.resolve", async () => {
    const root = await appRoot("computed");
    await writeFile(path.join(root, "policy.mjs"), 'export default { projectName: "Sibling" };\n');
    await writeFile(
      path.join(root, "resux.config.ts"),
      [
        'const url = import.meta.resolve("./policy.mjs");',
        "const mod = await import(url);",
        "export default mod.default;",
        "",
      ].join("\n"),
    );

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("Sibling");
  });
});

describe("the temp module keeps the config's own imports working", () => {
  it("resolves a relative import from the project, not from the temp directory", async () => {
    const root = await appRoot("relative");
    await writeFile(
      path.join(root, "halal-policy.mjs"),
      'export default { projectName: "RelativeApp", halalAI: { strict: true } };\n',
    );
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['import policy from "./halal-policy.mjs";', "export default policy;", ""].join("\n"),
    );

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("RelativeApp");
    expect(config.halalAI?.strict).toBe(true);
  });

  it("resolves import.meta.url to the config's own file, not the temp directory", async () => {
    const root = await appRoot("selfref");
    await writeFile(path.join(root, "policy.json"), JSON.stringify({ name: "FromSibling" }));
    await writeFile(
      path.join(root, "resux.config.ts"),
      [
        'import { readFileSync } from "node:fs";',
        'import { fileURLToPath } from "node:url";',
        'const policy = JSON.parse(readFileSync(fileURLToPath(new URL("./policy.json", import.meta.url)), "utf8"));',
        "export default { projectName: policy.name, halalAI: { strict: true } };",
        "",
      ].join("\n"),
    );

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("FromSibling");
  });

  it("resolves a bare import through the project's node_modules", async () => {
    const root = await appRoot("bare");
    const pkgDir = path.join(root, "node_modules", "probe-config-dep");
    await mkdir(pkgDir, { recursive: true });
    await writeFile(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "probe-config-dep", version: "1.0.0", type: "module", main: "index.mjs" }),
    );
    await writeFile(path.join(pkgDir, "index.mjs"), 'export default { projectName: "BareApp" };\n');
    await writeFile(
      path.join(root, "resux.config.ts"),
      ['import dep from "probe-config-dep";', "export default dep;", ""].join("\n"),
    );

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("BareApp");
  });
});

// The loader writes the transpiled config into the project's own directory and imports it from there, which is what makes
// every import form the project supports resolve as it does for the project. Two things follow that nothing checked: the
// file must not be left behind, and its name must not be one another process can predict and plant a module under.
describe("the temp module the loader writes beside the config", () => {
  it("is gone once the config has loaded", async () => {
    const root = await appRoot("temp-cleanup");
    await writeFile(path.join(root, "resux.config.ts"), 'export default { projectName: "TempCleanup" };\n');

    const config = await loadMainResuxConfig(root);
    expect(config.projectName).toBe("TempCleanup");
    expect((await readdir(root)).filter((name) => name.startsWith(".resux-temp-config-"))).toEqual([]);
  });

  it("is named by a random uuid, different on every load", async () => {
    const root = await appRoot("temp-name");
    // The config reports the path it was imported from, which is the temp file itself.
    await writeFile(path.join(root, "resux.config.ts"), "export default { tempUrl: import.meta.url };\n");

    const first = await loadMainResuxConfig(root);
    const second = await loadMainResuxConfig(root);
    const uuidName = /\.resux-temp-config-([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.mjs$/;
    expect(first.tempUrl).toMatch(uuidName);
    expect(second.tempUrl).toMatch(uuidName);
    expect(first.tempUrl).not.toBe(second.tempUrl);
  });
});
