import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertAppToolchainMatchesLock, assertToolchainMatchesLock, pinAppToolchainToLock } from "../scripts/report-runtime-metrics.mjs";

// The client chunk bundles Vue and the app's Vite decides what the minifier inlines, so a number measured on a tree whose
// installed toolchain drifted from package-lock.json is a number about a different build. The check that existed only
// warned, and three CI runs failed on a figure recorded that way.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) await rm(root, { recursive: true, force: true });
});

async function tree(installed: { vue?: string; vite?: string }, locked = { vue: "3.5.48", vite: "8.4.6" }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-toolchain-"));
  roots.push(root);
  await writeFile(
    path.join(root, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: {
        "node_modules/vue": { version: locked.vue },
        "node_modules/vite": { version: locked.vite },
      },
    }),
  );
  for (const [name, version] of Object.entries(installed)) {
    if (!version) continue;
    const directory = path.join(root, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version }));
  }
  return root;
}

describe("the measurement script refuses a drifted toolchain", () => {
  it("accepts a tree that matches the lock", async () => {
    const root = await tree({ vue: "3.5.48", vite: "8.4.6" });
    expect(() => assertToolchainMatchesLock(root)).not.toThrow();
  });

  it("refuses a Vite that does not match, and names both versions", async () => {
    const root = await tree({ vue: "3.5.48", vite: "8.4.4" });
    expect(() => assertToolchainMatchesLock(root)).toThrow(/vite: installed 8\.4\.4, package-lock\.json pins 8\.4\.6/);
    expect(() => assertToolchainMatchesLock(root)).toThrow(/Refusing to record a number/);
  });

  it("refuses a Vue that does not match", async () => {
    const root = await tree({ vue: "3.5.47", vite: "8.4.6" });
    expect(() => assertToolchainMatchesLock(root)).toThrow(/vue: installed 3\.5\.47, package-lock\.json pins 3\.5\.48/);
  });

  it("refuses a tree where the package is not installed at all", async () => {
    const root = await tree({ vite: "8.4.6" });
    expect(() => assertToolchainMatchesLock(root)).toThrow(/vue is not installed/);
  });
});

// The checkout's lock does not reach the app the script builds: the framework declares Vue and Vite as caret ranges, so a
// packed install resolves them from the registry. The pin and the check below are what stop a number being recorded for a
// build made by a newer Vue and Vite than package-lock.json names.

async function app(installed: { vue?: string; vite?: string }, declared: Record<string, string> = { resuxjs: "^1.20.3" }) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-metrics-app-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "runtime-metrics-app", private: true, type: "module", dependencies: declared }));
  for (const [name, version] of Object.entries(installed)) {
    if (!version) continue;
    const directory = path.join(root, "node_modules", name);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "package.json"), JSON.stringify({ name, version }));
  }
  return root;
}

describe("the app the script builds is held to the lock too", () => {
  it("pins the app's Vue and Vite to the locked versions, leaving its own dependencies alone", async () => {
    const checkout = await tree({ vue: "3.5.48", vite: "8.4.6" });
    const appRoot = await app({});
    await pinAppToolchainToLock(checkout, appRoot);
    const manifest = JSON.parse(await readFile(path.join(appRoot, "package.json"), "utf8"));
    expect(manifest.dependencies).toEqual({ resuxjs: "^1.20.3", vue: "3.5.48", vite: "8.4.6" });
  });

  it("accepts an app that installed the locked versions", async () => {
    const checkout = await tree({ vue: "3.5.48", vite: "8.4.6" });
    const appRoot = await app({ vue: "3.5.48", vite: "8.4.6" });
    await expect(assertAppToolchainMatchesLock(checkout, appRoot)).resolves.toEqual({ vue: "3.5.48", vite: "8.4.6" });
  });

  it("refuses an app that resolved a newer Vue than the lock, and names both versions", async () => {
    const checkout = await tree({ vue: "3.5.48", vite: "8.4.6" });
    const appRoot = await app({ vue: "3.5.49", vite: "8.4.6" });
    await expect(assertAppToolchainMatchesLock(checkout, appRoot)).rejects.toThrow(
      /Refusing to record a number on a drifted app toolchain - vue: installed 3\.5\.49, package-lock\.json pins 3\.5\.48/,
    );
  });

  it("refuses an app whose install left Vite out", async () => {
    const checkout = await tree({ vue: "3.5.48", vite: "8.4.6" });
    const appRoot = await app({ vue: "3.5.48" });
    await expect(assertAppToolchainMatchesLock(checkout, appRoot)).rejects.toThrow(/vite is not installed/);
  });
});
