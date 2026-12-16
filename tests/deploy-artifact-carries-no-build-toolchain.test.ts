import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What a deploy ships is what the server imports. The build toolchain is not part of that, and nothing under
// .output/server imports it: the server bundle's only path to Nitro is the framework's own build code, which an app's
// handler reaches through `resuxjs/node`.
//
// A resolution the deploy tracer could follow from there once cost every deploy 25 MB. The app-root nitropack was
// traced as a dependency, so Nitro copied it and its whole tree - @esbuild's 11 MB platform binary, the rollup plugin
// set, @vercel/nft - into .output/server/node_modules, and the default template went from 14 MB and 14 packages to
// 39 MB and 197. This holds the artifact at what the server actually needs.
//
// The app root here has a flat node_modules, which is what npm installs and the shape where the app owns a nitropack.
// Under a strict installer the app root cannot see one, and that shape would pass this without testing it.

const repoRoot = path.resolve(import.meta.dirname, "..");
const SECRET = "resux-deploy-artifact-verification-secret-0123456789";

/** The packages a deploy artifact must never carry: the build toolchain, by the names a reader would recognise. */
const BUILD_TOOLCHAIN = [/^@esbuild(\/|$)/, /^esbuild$/, /^rollup$/, /^@rollup\//, /^@vercel\/nft$/, /^nitropack$/];

/**
 * An app installed the way npm leaves one: the framework unpacked inside its own node_modules, and every other package
 * the repository resolved sitting flat at the app root. No network, and the framework is a real directory rather than a
 * link, because the build refuses to treat a linked checkout as an install.
 */
async function installedApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-size-"));
  const tarballDir = path.join(root, "tarball");
  await mkdir(tarballDir, { recursive: true });
  const packed = spawnSync("npm", ["pack", "--pack-destination", tarballDir], { cwd: repoRoot, encoding: "utf8" });
  expect(packed.status, packed.stderr).toBe(0);
  const tarball = path.join(tarballDir, (await readdir(tarballDir)).find((entry) => entry.endsWith(".tgz")) ?? "");

  const scaffold = spawnSync(
    process.execPath,
    [path.join(repoRoot, "dist", "create.js"), "app", "--template", "default", "--yes", "--no-install"],
    { cwd: root, encoding: "utf8" },
  );
  expect(scaffold.status, scaffold.stderr).toBe(0);
  const app = path.join(root, "app");
  const framework = path.join(app, "node_modules", "resuxjs");
  await mkdir(framework, { recursive: true });
  const unpacked = spawnSync("tar", ["-xzf", tarball, "-C", framework, "--strip-components=1"], { encoding: "utf8" });
  expect(unpacked.status, unpacked.stderr).toBe(0);
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry.startsWith(".")) continue;
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(app, "node_modules", entry), "dir");
  }
  return app;
}

describe("the deploy artifact", () => {
  it("carries what the server imports, not the build toolchain", async () => {
    const app = await installedApp();
    try {
      const built = spawnSync(process.execPath, [path.join(app, "node_modules", "resuxjs", "dist", "bin.js"), "build"], {
        cwd: app,
        encoding: "utf8",
        env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
      });
      expect(built.status, built.stderr.slice(-2000)).toBe(0);

      const copied = path.join(app, ".output", "server", "node_modules");
      expect(existsSync(copied), "the build copied no server dependencies at all").toBe(true);
      const packages = (await readdir(copied)).sort();

      const toolchain = packages.filter((entry) => BUILD_TOOLCHAIN.some((pattern) => pattern.test(entry)));
      expect(toolchain, `the deploy artifact carries the build toolchain: ${toolchain.join(", ")}`).toEqual([]);

      // Not a magic total: a count small enough that a package the server does not import cannot hide in it.
      expect(packages.length, `the deploy artifact carries ${packages.length} packages: ${packages.join(", ")}`).toBeLessThan(20);
    } finally {
      await rm(path.dirname(app), { recursive: true, force: true });
    }
  }, 240_000);
});
