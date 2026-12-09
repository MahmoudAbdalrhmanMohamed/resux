import { readdir } from "node:fs/promises";
import path from "node:path";

// Rollup's `assets/[name]-[hash][extname]`: the hash is 8 characters of base64url, so it can contain `-` and `_`.
// This pattern on its own does not prove a name carries a hash, and it is deliberately not tightened to pretend
// otherwise: a plain name like `bg-gradient.css` matches it. A name has to clear one more condition, membership in
// the set of names the bundler emitted, which `findUnhashedClientAssets` requires. The pattern is here to catch the
// other failure, a bundler whose `assetFileNames` dropped the hash, where the emitted name has none either. The one
// shape this does not catch: a plugin that calls `emitFile` with a fixed name that happens to contain an
// 8-character segment, which satisfies both conditions while the name is not a content hash.
const HASHED_ASSET_NAME = /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/;

async function listFiles(directory: string, base = directory): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    // A directory this check cannot read must not be skipped: everything under `/__resux/assets` is served
    // immutable, so an uninspected subtree could hold a file that has no content hash. A directory that is not
    // there is different: a project with no client assets emits none, and there is nothing to check.
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    const shown = path.relative(base, directory) || directory;
    throw new Error(
      `[resux] could not read ${shown} while checking that /__resux/assets is content-hashed: ${(error as Error).message}`,
    );
  }
  const nested = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(directory, entry.name);
      return entry.isDirectory()
        ? listFiles(full, base)
        : [path.relative(base, full).split(path.sep).join("/")];
    }),
  );
  return nested.flat();
}

/**
 * Files under `/__resux/assets` are served with a year-long immutable cache, which is only safe while every file
 * name carries a content hash. Returns the files in `assetsDir` that do not: either the name has no hash, or the
 * file is not one the bundler emitted (something else wrote it there, under a name nobody hashed).
 * `emittedFileNames` are the bundler's own `assets/...` output names.
 */
export async function findUnhashedClientAssets(assetsDir: string, emittedFileNames: Iterable<string>): Promise<string[]> {
  const emitted = new Set(
    [...emittedFileNames].map((name) => name.replace(/^assets\//, "")),
  );
  const bad: string[] = [];
  for (const file of await listFiles(assetsDir)) {
    if (!HASHED_ASSET_NAME.test(file) || !emitted.has(file)) {
      bad.push(file);
    }
  }
  return bad.sort((a, b) => a.localeCompare(b));
}

export function collectEmittedAssetNames(result: unknown): string[] {
  const outputs = Array.isArray(result) ? result : [result];
  const names: string[] = [];
  for (const item of outputs) {
    const list = (item as { output?: Array<{ type?: string; fileName?: string }> } | undefined)?.output;
    for (const chunk of list ?? []) {
      if (chunk.type === "asset" && typeof chunk.fileName === "string") {
        names.push(chunk.fileName);
      }
    }
  }
  return names;
}
