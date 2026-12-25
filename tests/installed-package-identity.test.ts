import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { canonicalInstalledPath, resolveInstalledPackage } from "../src/installed-package.ts";

// node_modules/<name> is a directory name, not an identity. A stale install, a hand-made link or a badly packed tarball
// can put a different package there, and the directory walk - the one answer that does not go through a resolver - used
// to accept it because the directory existed. A caller then reads, copies or reports a package the app never asked for;
// in the deploy's copy ladder that package's whole dependency tree goes into every serverless function.
//
// The entry path already compares the manifest's name on the way up. This is the same comparison on the walk.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** An app whose node_modules/<name> holds a manifest naming something else, and nothing resolvable through exports. */
async function appWithImpostor(name: string, manifestName: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-identity-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "app", private: true }), "utf8");
  const directory = path.join(root, "node_modules", ...name.split("/"));
  await mkdir(directory, { recursive: true });
  // Exports that expose no root entry and no ./package.json, so the walk is the only path that can answer.
  await writeFile(
    path.join(directory, "package.json"),
    JSON.stringify({ name: manifestName, version: "1.0.0", type: "module", exports: { "./only": "./index.js" } }),
    "utf8",
  );
  await writeFile(path.join(directory, "index.js"), "export default 1;\n", "utf8");
  return root;
}

it("does not report a directory holding a different package as found", async () => {
  const root = await appWithImpostor("resuxjs", "totally-other-package");

  expect(
    resolveInstalledPackage(root, "resuxjs").status,
    "a directory named resuxjs holding another package was reported as resuxjs",
  ).toBe("absent");
});

it("still finds an install whose manifest names the package that was asked for", async () => {
  const root = await appWithImpostor("resuxjs", "resuxjs");

  const installed = resolveInstalledPackage(root, "resuxjs");

  expect(installed.status).toBe("found");
  // The resolver reports the canonical directory. On Windows os.tmpdir() hands back the short form (RUNNER~1), so the
  // expectation is built the same way the module builds its own answers.
  expect(installed.status === "found" ? installed.root : null).toBe(
    canonicalInstalledPath(path.join(root, "node_modules", "resuxjs")),
  );
});
