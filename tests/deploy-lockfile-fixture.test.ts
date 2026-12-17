// The deploy-target check installs its fixture app from a committed lockfile, so that a run cannot resolve the
// framework's dependency ranges against the live registry: on 2026-12-17 a package published mid-run reddened every
// template job for a reason unrelated to the change, and this check runs on every push. These tests are the part that
// fails when that stops being true - a fixture that drifts from the framework's declared ranges, a fixture that
// quietly carries the framework, or a script that goes back to `npm install`.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertDeployLockfileMatches,
  canonicalDependencies,
  deployInstallPackageJson,
  deployLockfilePath,
} from "../scripts/lib/deploy-lockfile.mjs";

const root = process.cwd();
const frameworkManifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const lockfilePath = deployLockfilePath(root);
const lockfile = JSON.parse(readFileSync(lockfilePath, "utf8"));
const installTime = deployInstallPackageJson(frameworkManifest);
const copy = () => structuredClone(lockfile);

describe("the deploy lockfile fixture", () => {
  it("pins exactly the dependencies the framework declares, at its ranges", () => {
    // A range changed in the framework's package.json without regenerating this fixture is the drift that makes npm ci
    // fail with a message naming neither the fixture nor the command.
    const pinned = canonicalDependencies(lockfile.packages[""].dependencies);
    const declared = canonicalDependencies(frameworkManifest.dependencies);
    expect(pinned).toEqual(declared);
    expect(() => assertDeployLockfileMatches(lockfile, installTime, lockfilePath)).not.toThrow();
  });

  it("resolves every declared dependency, so npm ci installs the whole tree", () => {
    // npm prunes a lockfile node that nothing in package.json reaches. A fixture that declared a dependency it does not
    // resolve would install an incomplete tree, which is how npm 11 in CI once installed 28 packages of 446.
    for (const name of Object.keys(frameworkManifest.dependencies)) {
      expect(lockfile.packages[`node_modules/${name}`], `${name} is declared but not resolved`).toBeTruthy();
    }
  });

  it("keeps the framework itself out of the lockfile", () => {
    // A `file:` entry would carry an integrity hash computed from one build, so it would churn on every framework change
    // and arrive as a diff nobody can review. The framework is unpacked from the packed tarball instead.
    expect(lockfile.packages["node_modules/resuxjs"]).toBeUndefined();
  });

  it("refuses a fixture that has drifted from the framework's ranges", () => {
    const drifted = copy();
    drifted.packages[""].dependencies.vue = "^0.0.1";
    expect(() => assertDeployLockfileMatches(drifted, installTime, lockfilePath)).toThrow(/update:deploy-lockfile/);
  });

  it("refuses a fixture that carries a framework entry", () => {
    const withFramework = copy();
    withFramework.packages["node_modules/resuxjs"] = { version: "1.13.3", resolved: "file:resuxjs-1.13.3.tgz" };
    expect(() => assertDeployLockfileMatches(withFramework, installTime, lockfilePath)).toThrow(/carries a framework entry/);
  });

  it("refuses a fixture with no resolved entry for a declared dependency", () => {
    const incomplete = copy();
    delete incomplete.packages["node_modules/h3"];
    expect(() => assertDeployLockfileMatches(incomplete, installTime, lockfilePath)).toThrow(/no resolved entry for h3/);
  });

  it("installs from the lockfile, never from a live registry resolution", () => {
    // The guard above only runs if the script calls it, and the whole point is that nobody can quietly go back to
    // `npm install` here: that is the line this test exists to hold.
    const script = readFileSync(path.join(root, "scripts", "verify-deploy-targets.mjs"), "utf8");
    expect(script).toContain('"ci", "--no-audit", "--no-fund"');
    expect(script).not.toMatch(/\[\s*"install"/);
    expect(script).not.toContain("--package-lock=false");
    expect(script).toContain("assertDeployLockfileMatches(lockfile, installTime, lockfilePath)");
    expect(script).toContain("installPackedFramework({ projectRoot: appRoot, tarballPath: options.tarballPath })");
  });
});
