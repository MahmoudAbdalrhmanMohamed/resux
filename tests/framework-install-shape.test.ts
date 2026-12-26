import { lstat, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { formatFrameworkSymlinkWarning, resolveFrameworkInstallShape } from "../src/cli.ts";
import { resolveInstalledPackage } from "../src/installed-package.ts";

// One case below is about a root that cannot be canonicalised at all: the platform's own realpath refuses it and every
// ancestor of it, which on a real filesystem is a path on a drive that is not there. Nothing on this box produces that
// state, so it is injected for the fixture's own directory while that test sets `refuseUnder`, and every other path - and
// every other test in this file - gets the real thing.
//
// The refusal covers every spelling of the fixture's directory, and that is the fixture's whole job: the resolver answers
// with the real path of what it found, so a refusal set on the one spelling `mkdtemp` returned never applies to the answer.
// That went unnoticed while the two spellings were one string, which is every platform whose temporary directory is a
// plain directory - and on macOS they are not: `os.tmpdir()` answers `/var/folders/...` for a realpath of
// `/private/var/folders/...`, so the fixture canonicalised and its own guard said so. The condition is built here, in both
// spellings, rather than left to the platform to provide.
let refuseUnder: string[] = [];

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  const refuses = (target: unknown): boolean => {
    if (refuseUnder.length === 0) return false;
    const value = String(target).replace(/[\\/]+$/, "");
    return refuseUnder.some((root) => value === root || value.startsWith(`${root}${path.sep}`)
      || root.startsWith(`${value}${path.sep}`));
  };
  const invalid = (): Error => Object.assign(new Error("EINVAL: invalid argument, realpath"), { code: "EINVAL" });
  const realpathSync = Object.assign(
    (target: Parameters<typeof actual.realpathSync>[0], options?: Parameters<typeof actual.realpathSync>[1]) => {
      if (refuses(target)) throw invalid();
      return actual.realpathSync(target, options as never);
    },
    {
      native: (target: Parameters<typeof actual.realpathSync>[0], options?: Parameters<typeof actual.realpathSync>[1]) => {
        if (refuses(target)) throw invalid();
        return actual.realpathSync.native(target, options as never);
      },
    },
  );
  return { ...actual, realpathSync };
});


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

/**
 * A package whose "exports" does not expose ./package.json: the shape the shared resolver reaches through its entry and
 * a package-root walk, and the shape this check used to return null for. Written once because both cases below need the
 * same package and only the way it is installed may differ.
 */
async function writePackageHidingItsManifest(directory: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name: "resuxjs", version: "0.0.0", type: "module", exports: { ".": "./index.js" } }),
  );
  await writeFile(path.join(directory, "index.js"), "export default 1;\n");
}

describe("a framework whose exports map hides ./package.json", () => {
  it("flags a symlinked checkout of that shape, after proving the install is a symlink", async () => {
    // Newly warned: this install is not found through ./package.json, so the old check returned null and said nothing
    // while Nitro bundled the checkout anyway. The warning is only honest if what it fires on is really a symlinked
    // checkout, so the fixture builds one and the test proves the link and its target before asserting the warning.
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-symlinked-hidden-manifest-"));
    await writeAppPackage(appRoot);
    const checkout = await mkdtemp(path.join(os.tmpdir(), "resux-hidden-manifest-checkout-"));
    await writePackageHidingItsManifest(checkout);
    await mkdir(path.join(appRoot, "node_modules"), { recursive: true });
    const link = path.join(appRoot, "node_modules", "resuxjs");
    await symlink(checkout, link, "dir");
    expect((await lstat(link)).isSymbolicLink(), "the fixture is not a symlink, so it proves nothing").toBe(true);
    expect(await realpath(link)).toBe(await realpath(checkout));

    const shape = resolveFrameworkInstallShape(appRoot);

    expect(
      shape?.outsideNodeModules,
      "a symlinked checkout whose exports hides ./package.json was not reported at all",
    ).toBe(true);
    expect(shape?.packageRoot).toBe(await realpath(checkout));
  });

  it("stays quiet for a real install of that shape, which is not a symlink", async () => {
    // The other half of the same change: the identical package, copied into node_modules instead of linked. If the new
    // resolution path made this warn, the warning would be firing on a normal install, which is worse than missing one.
    const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-installed-hidden-manifest-"));
    await writeAppPackage(appRoot);
    const packageRoot = path.join(appRoot, "node_modules", "resuxjs");
    await writePackageHidingItsManifest(packageRoot);
    expect((await lstat(packageRoot)).isSymbolicLink()).toBe(false);

    const shape = resolveFrameworkInstallShape(appRoot);

    expect(
      shape?.outsideNodeModules,
      "a real install whose exports hides ./package.json was not resolved at all, so the quiet case proves nothing",
    ).toBe(false);
    expect(shape?.packageRoot).toBe(await realpath(packageRoot));
  });
});

it("reports the install's directory as its realpath, so a caller can compare it to one", async () => {
  // Windows answers the same directory two ways: the 8.3 short form a temp path can arrive in (C:\...\RUNNER~1\...) and
  // the long form realpath returns. The compiler and the deploy both compare a resolved root against a realpath, so a
  // root in the short form is a comparison that fails for a directory that is right there - which is what the runner
  // caught. The fixture makes the two forms differ on every platform: the app is reached through a link, and the
  // package is one only the directory walk can find (an exports map with no "." entry), so the walk builds a path out
  // of the link rather than resolving one. The assertion is on the resolver's own answer, because the cli realpaths
  // what it is given and would hide the difference.
  const realApp = await mkdtemp(path.join(os.tmpdir(), "resux-canonical-root-"));
  const linkParent = await mkdtemp(path.join(os.tmpdir(), "resux-canonical-link-"));
  const appLink = path.join(linkParent, "app");
  await symlink(realApp, appLink, "dir");
  await writeAppPackage(realApp);
  const packageRoot = path.join(realApp, "node_modules", "resuxjs");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    path.join(packageRoot, "package.json"),
    JSON.stringify({ name: "resuxjs", version: "0.0.0", type: "module", exports: { "./only": "./index.js" } }),
  );
  await writeFile(path.join(packageRoot, "index.js"), "export default 1;\n");

  const installed = resolveInstalledPackage(appLink, "resuxjs");

  expect(installed.status).toBe("found");
  expect(
    installed.status === "found" ? installed.root : null,
    "the resolved root is not the realpath, so a caller cannot compare it to one",
  ).toBe(await realpath(packageRoot));
  expect(installed.status === "found" ? installed.root : null).not.toBe(path.join(appLink, "node_modules", "resuxjs"));
  expect(resolveFrameworkInstallShape(appLink)?.outsideNodeModules).toBe(false);
});

it("reports nothing for a root it could not canonicalise, rather than a warning it cannot stand behind", async () => {
  // The last resort in canonicalRoot returns the path it resolved. On Windows that can still be the 8.3 short form, which
  // does not match the node_modules test this warning is built on, so a normal install would be reported as a symlinked
  // checkout. A warning that fires on a normal install is worse than one that misses: no shape, no warning.
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-uncanonical-"));
  await writeAppPackage(appRoot);
  const packageRoot = path.join(appRoot, "node_modules", "resuxjs");
  await mkdir(packageRoot, { recursive: true });
  await writeFile(
    path.join(packageRoot, "package.json"),
    JSON.stringify({ name: "resuxjs", version: "0.0.0", type: "module", exports: { ".": "./index.js" } }),
  );
  await writeFile(path.join(packageRoot, "index.js"), "export default 1;\n");

  refuseUnder = [...new Set([appRoot, await realpath(appRoot)])];
  try {
    const installed = resolveInstalledPackage(appRoot, "resuxjs");
    expect(
      installed.status === "found" ? installed.rootCanonical : null,
      "the fixture canonicalised, so it proves nothing about the case it is here for",
    ).toBe(false);
    expect(resolveFrameworkInstallShape(appRoot), "a root that could not be canonicalised was reported as a shape").toBeNull();
  } finally {
    refuseUnder = [];
  }
});
