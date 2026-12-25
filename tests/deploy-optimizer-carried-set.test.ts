import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { copyImageOptimizer } from "../src/deploy/node.js";

// The deploy carries sharp and the packages sharp loads, and refuses an artifact that would carry a partial set: a
// deploy that reports success and then fails on the first image request is the failure this list exists to stop.
//
// The refusal looked only at the platform binaries. An artifact carrying sharp but not @img/colour, detect-libc or
// semver passed the check and could not load either - the same silent half-deploy, one package over. These tests drive
// the copy step itself rather than a built artifact, because the question is which names the set is checked against.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** The packages sharp loads on this host: itself, its three dependencies, and the platform binary pair. */
function optimizerPackageNames(): string[] {
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const names = ["sharp", "@img/colour", "detect-libc", "semver", `@img/sharp-${platform}-${process.arch}`];
  if (platform !== "win32") names.push(`@img/sharp-libvips-${platform}-${process.arch}`);
  return names;
}

const exists = (target: string): Promise<boolean> => access(target).then(() => true, () => false);

async function appWithOptimizer(omit: string[] = []): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-optimizer-set-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-app", private: true }), "utf8");
  const modules = path.join(root, "node_modules");
  for (const name of optimizerPackageNames()) {
    if (omit.includes(name)) continue;
    const directory = path.join(modules, ...name.split("/"));
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0" }), "utf8");
    await writeFile(path.join(directory, "index.js"), "module.exports = {};\n", "utf8");
  }
  return root;
}

const artifactModules = (root: string): string => path.join(root, ".output", "server", "node_modules");

/**
 * sharp installed the way npm nests a dependency when versions conflict: sharp at the top level, its three dependencies
 * inside sharp's own node_modules, and the platform binaries where npm puts optional platform packages. Nothing but
 * sharp and the binaries resolves from the app root, and the copy of sharp carries the three with it.
 */
async function appWithNestedDependencies(): Promise<string> {
  const root = await appWithOptimizer(["@img/colour", "detect-libc", "semver"]);
  const sharpRoot = path.join(root, "node_modules", "sharp");
  for (const name of ["@img/colour", "detect-libc", "semver"]) {
    const directory = path.join(sharpRoot, "node_modules", ...name.split("/"));
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version: "1.0.0" }), "utf8");
    await writeFile(path.join(directory, "index.js"), "module.exports = {};\n", "utf8");
  }
  return root;
}

it("carries every package sharp loads, not only the platform binaries", async () => {
  const root = await appWithOptimizer();
  const carried = await copyImageOptimizer(root, artifactModules(root));
  expect(carried.sort()).toEqual(optimizerPackageNames().sort());
  for (const name of optimizerPackageNames()) {
    expect(await exists(path.join(artifactModules(root), ...name.split("/"))), `${name} was not copied`).toBe(true);
  }
}, 30_000);

it("refuses a set that is missing a package sharp loads but that is not a platform binary", async () => {
  // A store layout can keep semver inside the framework's own node_modules while sharp resolves from the app root.
  // Before this check covered the whole set, that deploy shipped a sharp that cannot load and reported success.
  const root = await appWithOptimizer(["semver"]);
  await expect(copyImageOptimizer(root, artifactModules(root))).rejects.toThrow(
    /carried sharp but not every package it loads \(semver\)/,
  );
}, 30_000);

it("refuses a set that is missing the platform binary", async () => {
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const binary = `@img/sharp-${platform}-${process.arch}`;
  const root = await appWithOptimizer([binary]);
  await expect(copyImageOptimizer(root, artifactModules(root))).rejects.toThrow(
    new RegExp(`carried sharp but not every package it loads \\(${binary.replace(/[/]/g, "\\/")}`),
  );
}, 30_000);

it("accepts packages that travel nested inside sharp, which is what the artifact is asked", async () => {
  // The artifact is the question, not the app root: npm nests a dependency inside its parent when versions conflict, and
  // sharp's copy carries sharp/node_modules with it. Asking the app root called those three missing and refused a deploy
  // whose artifact loads - the CI red this case exists for.
  const root = await appWithNestedDependencies();
  const carried = await copyImageOptimizer(root, artifactModules(root));
  expect(carried.sort()).toEqual(optimizerPackageNames().sort());
  for (const name of ["@img/colour", "detect-libc", "semver"]) {
    expect(
      await exists(path.join(artifactModules(root), "sharp", "node_modules", ...name.split("/"), "package.json")),
      `${name} was not carried inside sharp's copy`,
    ).toBe(true);
  }
}, 30_000);

it("refuses a package that is in neither place: not beside sharp in the artifact, not inside it", async () => {
  // The other direction, on the same layout: nested dependencies travel, a dependency that is nested nowhere and
  // resolvable nowhere does not, and the refusal names it.
  const root = await appWithNestedDependencies();
  await rm(path.join(root, "node_modules", "sharp", "node_modules", "semver"), { recursive: true, force: true });
  await expect(copyImageOptimizer(root, artifactModules(root))).rejects.toThrow(
    /carried sharp but not every package it loads \(semver\)/,
  );
}, 30_000);
