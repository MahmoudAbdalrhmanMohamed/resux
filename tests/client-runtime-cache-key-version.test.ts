import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { readPackageVersion } from "../src/compiler/index.ts";

// The client runtime's file name carries the version of every package the runtime bundles, so an upgrade that changes
// the emitted bytes changes the name. The version was read through `${name}/package.json` from the compiler's own
// directory: a package whose "exports" lists subpaths and nothing else has no such subpath, the read returned "", and
// the key lost the version it exists to carry - so an upgrade could be served the runtime built from the version before
// it, under a name that never changed.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** An app with one installed package whose exports exposes a subpath and nothing else. */
async function installWithHiddenExports(name: string, version: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-cache-key-"));
  roots.push(root);
  const directory = path.join(root, "node_modules", ...name.split("/"));
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name, version, type: "module", exports: { "./only": "./index.js" } }),
    "utf8",
  );
  await writeFile(path.join(directory, "index.js"), "export default 1;\n", "utf8");
  return root;
}

it("carries the version of a package whose exports hides ./package.json", async () => {
  const root = await installWithHiddenExports("h3", "1.15.4");

  expect(
    readPackageVersion("h3", root),
    "the cache key lost the version of an install the compiler can see",
  ).toBe("1.15.4");
});

it("carries a scoped package's version the same way", async () => {
  const root = await installWithHiddenExports("@vue/server-renderer", "3.5.13");

  expect(readPackageVersion("@vue/server-renderer", root)).toBe("3.5.13");
});

it("still says nothing for a package that is not installed", async () => {
  const root = await installWithHiddenExports("h3", "1.15.4");

  expect(readPackageVersion("uncrypto", root)).toBe("");
});
