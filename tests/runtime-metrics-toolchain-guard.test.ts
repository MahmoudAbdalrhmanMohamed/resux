import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assertToolchainMatchesLock } from "../scripts/report-runtime-metrics.mjs";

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
