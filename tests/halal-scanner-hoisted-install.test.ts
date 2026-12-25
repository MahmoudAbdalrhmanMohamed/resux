import { spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pathToFileURL } from "node:url";
import { canonicalInstalledPath, describeInstalledPath } from "../src/installed-package.js";

// The scanner judges each installed dependency by what its own package.json says - description and keywords go through
// the keyword rules, and a match on gambling, riba, adult, alcohol or drugs is a block. It read that manifest from
// `<app root>/node_modules/<name>/package.json`, so in a hoisted install - a workspace, or any app in a subdirectory of a
// repository - every hoisted dependency looked uninstalled and was judged by its name alone: the same dependency was
// blocked at an app-level install and allowed at a hoisted one.
//
// Reading it where the install is must not collapse the other distinction the old code kept: absent and present-but-
// unreadable are different answers. An unreadable manifest is reported, because a package judged by its name alone is
// exactly what that reporter exists to surface.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

// A dependency whose name says nothing and whose metadata says everything: only a reader of its manifest can refuse it.
const gamblingPackage = {
  name: "spins",
  version: "1.0.0",
  description: "casino slots and sports betting engine",
  keywords: ["casino", "betting", "slots"],
  main: "index.js",
};

async function frameworkCopy(target: string): Promise<void> {
  await mkdir(target, { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(target, "package.json"));
  await cp(path.join(repoRoot, "dist"), path.join(target, "dist"), { recursive: true });
}

async function appWithDependency(options: { hoisted: boolean; manifest: "readable" | "broken" }): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-hoisted-"));
  roots.push(root);
  const app = options.hoisted ? path.join(root, "app") : root;
  const modules = path.join(options.hoisted ? root : app, "node_modules");
  await mkdir(modules, { recursive: true });
  // In the hoisted layout the framework and the dependency sit at the workspace root and the app is one directory down;
  // in the app-level layout both sit beside the app's own package.json.
  await frameworkCopy(path.join(modules, "resuxjs"));
  await mkdir(path.join(modules, "spins"), { recursive: true });
  await writeFile(
    path.join(modules, "spins", "package.json"),
    options.manifest === "broken" ? "{ this is not json\n" : JSON.stringify(gamblingPackage),
    "utf8",
  );
  await writeFile(path.join(modules, "spins", "index.js"), "module.exports = {};\n", "utf8");

  await mkdir(path.join(app, "pages"), { recursive: true });
  await writeFile(path.join(app, "pages", "index.vue"), "<template><main><h1>hi</h1></main></template>\n", "utf8");
  await writeFile(
    path.join(app, "package.json"),
    JSON.stringify({ name: "halal-app", private: true, type: "module", dependencies: { resuxjs: "^1.18.3", spins: "1.0.0" } }),
    "utf8",
  );
  await writeFile(
    path.join(app, "resux.config.ts"),
    'export default defineResuxConfig({ deploy: { target: "node" } });\n',
    "utf8",
  );
  return app;
}

async function buildAndReadReport(app: string): Promise<{ status: number | null; report: any }> {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: app,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: "0123456789abcdef0123456789abcdef" },
  });
  const report = JSON.parse(await readFile(path.join(app, ".resux", "halal-report.json"), "utf8"));
  return { status: result.status, report };
}

it("blocks a dependency whose metadata names gambling when the install is above the app", async () => {
  const app = await appWithDependency({ hoisted: true, manifest: "readable" });
  const { status, report } = await buildAndReadReport(app);
  // The behaviour: the dependency is read and refused, not passed because npm put it one directory up.
  expect(report.status).toBe("blocked");
  expect(report.categories).toContain("haram_business");
  expect(report.reasons.join("\n")).toMatch(/Dependency spins metadata matches gambling pattern/);
  expect(status).not.toBe(0);
}, 240_000);

it("blocks the same dependency at an app-level install", async () => {
  const app = await appWithDependency({ hoisted: false, manifest: "readable" });
  const { status, report } = await buildAndReadReport(app);
  expect(report.status).toBe("blocked");
  expect(report.reasons.join("\n")).toMatch(/Dependency spins metadata matches gambling pattern/);
  expect(status).not.toBe(0);
}, 240_000);

it("reports a manifest it cannot read instead of treating the package as absent", async () => {
  // Present but unparseable is not absent: the package is installed, its manifest is broken, and the rules can only
  // judge it by its name, which a person has to see.
  const app = await appWithDependency({ hoisted: false, manifest: "broken" });
  const { status, report } = await buildAndReadReport(app);
  expect(report.reasons.join("\n")).toMatch(/dependency manifest the scanner could not read/);
  expect(report.status).toBe("review_required");
  expect(status).not.toBe(0);
}, 240_000);

describe("how an installed file is described in a report", () => {
  // Built the way a real root arrives, on both platforms: os.tmpdir() is absolute everywhere and path.join uses the
  // platform's separator. A literal "/tmp/..." root is a POSIX path, and on Windows it is a single relative segment -
  // the disagreement between a root and a manifest that this helper exists to settle, reproduced inside its own test.
  const root = path.join(os.tmpdir(), "resux-describe-app");
  const forward = (value: string): string => value.split(path.sep).join("/");

  it("is relative to the app root, with forward slashes, for a file inside it", () => {
    const manifest = path.join(root, "node_modules", "broken-pkg", "package.json");
    expect(describeInstalledPath(root, manifest)).toBe("node_modules/broken-pkg/package.json");
  });

  it("is relative for the same file handed over as a file URL", () => {
    // Node reports an unparseable manifest by URL on some platforms, and a URL passed to path.relative produces a
    // pathname with the drive letter and a "?" in it - which is how a Windows run named a manifest the test could not
    // match.
    const manifest = path.join(root, "node_modules", "broken-pkg", "package.json");
    expect(describeInstalledPath(root, pathToFileURL(manifest).href)).toBe("node_modules/broken-pkg/package.json");
  });

  it("is absolute and forward-slash normalised above the app root, which is where a hoisted install lives", () => {
    const above = path.join(os.tmpdir(), "node_modules", "broken-pkg", "package.json");
    // One form on every platform: a native separator here is the second spelling this round was about. Absolute because
    // the file sits above the app root, and in the canonical form the helper compares in - a Windows runner hands the
    // temp directory over in its 8.3 short form and the report names the long one, which is the same directory. The
    // expectation is built with the helper the product uses, not with the raw path this test happens to hold.
    expect(describeInstalledPath(root, above)).toBe(forward(canonicalInstalledPath(above)));
  });

  it("names the same file the same way when the app root is reached through a link", async () => {
    // The disagreement a short name produces, produced on any platform: the same directory under two spellings. Every
    // comparison the report makes has to survive it, which is what the canonicalisation is for.
    const realApp = await mkdtemp(path.join(os.tmpdir(), "resux-describe-real-"));
    const linkParent = await mkdtemp(path.join(os.tmpdir(), "resux-describe-link-"));
    const appLink = path.join(linkParent, "app");
    await symlink(realApp, appLink, "dir");
    await mkdir(path.join(realApp, "node_modules", "broken-pkg"), { recursive: true });
    await writeFile(path.join(realApp, "node_modules", "broken-pkg", "package.json"), "{ broken\n", "utf8");

    expect(describeInstalledPath(appLink, path.join(appLink, "node_modules", "broken-pkg", "package.json")))
      .toBe("node_modules/broken-pkg/package.json");
    expect(describeInstalledPath(realApp, path.join(appLink, "node_modules", "broken-pkg", "package.json")))
      .toBe("node_modules/broken-pkg/package.json");
    const above = path.join(linkParent, "node_modules", "broken-pkg", "package.json");
    expect(describeInstalledPath(appLink, above)).toBe(forward(canonicalInstalledPath(above)));
  });

  // The Windows cases, with Windows inputs, proved on whatever platform runs this: the failure was a resolved path that
  // arrived namespaced (\\?\C:\...) or as a file URL, and path.relative against a plain root could not see it as
  // inside. Nothing here depends on the host being Windows, and every shape is built with path.win32, so no separator
  // in them is a hand-written string.
  const win = path.win32;
  const windowsRoot = win.join("C:\\Users\\X", "app");
  const windowsManifest = win.join(windowsRoot, "node_modules", "p", "package.json");
  const namespaced = (value: string): string => `\\\\?\\${value}`;

  it("sees a namespaced Windows path as inside a plain Windows root", () => {
    expect(describeInstalledPath(windowsRoot, namespaced(windowsManifest))).toBe("node_modules/p/package.json");
  });

  it("ignores the case of the drive letter and the directories", () => {
    expect(describeInstalledPath(win.join("c:\\users\\x", "app"), windowsManifest)).toBe("node_modules/p/package.json");
  });

  it("sees a plain Windows path as inside a namespaced root", () => {
    expect(describeInstalledPath(namespaced(windowsRoot), windowsManifest)).toBe("node_modules/p/package.json");
  });

  it("reads a namespaced UNC path as the share it names", () => {
    const shareRoot = win.join("\\\\server\\share", "app");
    const manifest = win.join(shareRoot, "node_modules", "p", "package.json");
    // The namespaced form of the same file: the marker, then the share path without its leading backslashes.
    expect(describeInstalledPath(shareRoot, `\\\\?\\UNC\\${manifest.slice(2)}`)).toBe("node_modules/p/package.json");
  });

  it("reads a namespaced UNC marker written in lower case as the share it names", () => {
    // Windows writes UNC uppercase and Node's resolution produces uppercase, so a lower-case marker arrives only from
    // another tool's path. Matching the marker with case would strip the namespace and leave `unc\\server\\share\\...`,
    // which is not recognised as a share and describes as a relative-looking path for something that is not relative.
    const shareRoot = win.join("server", "share", "app");
    const manifest = win.join(shareRoot, "node_modules", "p", "package.json");
    expect(describeInstalledPath(`\\\\?\\UNC\\${shareRoot}`, `\\\\?\\unc\\${manifest}`)).toBe("node_modules/p/package.json");
    expect(describeInstalledPath(`\\\\?\\unc\\${shareRoot}`, `\\\\?\\UNC\\${manifest}`)).toBe("node_modules/p/package.json");
  });

  it("reports a Windows path outside the app root as an absolute path with forward slashes", () => {
    const outside = win.join("C:\\Users\\X", "other", "node_modules", "p", "package.json");
    expect(describeInstalledPath(windowsRoot, outside)).toBe(outside.split("\\").join("/"));
  });

  it("converts a Windows file URL before comparing it", () => {
    expect(describeInstalledPath(windowsRoot, "file:///C:/Users/X/app/node_modules/p/package.json"))
      .toBe("node_modules/p/package.json");
  });
});
