// The two halves of a build output that the artifact budget has to tell apart: the bytes a server runs, and the source
// maps the deploy step moves out of them. Shared by scripts/test-deploy-artifact.mjs and its test, so the number the
// script prints and the number the test asserts come from one function.
import { readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

/**
 * A directory's bytes, the bytes of the source maps inside it, and the same total per top-level package in its
 * node_modules. A package's figure counts its maps too: the artifact's total is what a server carries, maps included,
 * which is why the maps are reported separately rather than subtracted.
 */
export async function measureTree(dir) {
  let total = 0;
  let maps = 0;
  const packages = new Map();
  const walk = async (current, owner) => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        const nextOwner = owner ?? (path.basename(current) === "node_modules" ? entry.name : null);
        await walk(full, nextOwner);
      } else if (entry.isFile()) {
        const size = (await stat(full)).size;
        total += size;
        if (entry.name.endsWith(".map")) maps += size;
        if (owner) packages.set(owner, (packages.get(owner) ?? 0) + size);
      }
    }
  };
  await walk(dir, null);
  return { total, maps, packages };
}

/**
 * The bytes the deploy step moved out of `.output/server`, under `.output/sourcemaps/server`. Zero when nothing was
 * moved, which is what a build that never ran the node deploy step looks like.
 */
export async function measureMovedSourceMaps(appRoot) {
  const dir = path.join(appRoot, ".output", "sourcemaps", "server");
  return existsSync(dir) ? (await measureTree(dir)).total : 0;
}
