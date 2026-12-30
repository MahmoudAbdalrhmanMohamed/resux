/**
 * The key a bundled server build looks a compiled copy up by, or null when the id is not a copy.
 *
 * `ensureCompiledUserModule` writes a project module's copy under `<out>/server/imported/<path>.mjs` and records it by
 * that path relative to the build output. This turns the id the bundler asks about into the same key. It is pure
 * string work on purpose: `path.relative` between the compiler's spelling of the output directory and the bundler's
 * returns an absolute path on Windows when the drive letter differs in case, which is how the first version of this
 * fix passed on Linux and did nothing on a Windows runner.
 *
 * @internal
 */
export function importedServerModuleKey(id: string, outDir: string): string | null {
  const toForwardSlashes = (value: string): string => value.replace(/\\/g, "/");
  // A query is not part of the path. Without this, a marker that appears only in a query would key a copy the id does
  // not name, which is a wrong-module substitution rather than a lookup.
  const normalizedId = toForwardSlashes(id).split("?")[0];
  const normalizedOut = toForwardSlashes(outDir).replace(/\/+$/, "");
  const lowerId = normalizedId.toLowerCase();
  // Compare the prefix lower-cased: a drive letter may differ in case between the two sides, and a UNC share
  // (//server/share) is two segments that have to match as a whole.
  if (normalizedOut && lowerId.startsWith(`${normalizedOut.toLowerCase()}/`)) {
    return isCopyKey(normalizedId.slice(normalizedOut.length + 1));
  }
  // A copy reached through a path that is not spelled from the output directory: take the marker and what follows the
  // first one, which is the key the writer recorded even when the copied path itself contains the marker again.
  const marker = "/server/imported/";
  const at = lowerId.indexOf(marker);
  if (at === -1) {
    return null;
  }
  // The marker alone does not prove the id is a copy: an app may hold a directory literally named server/imported, and
  // a lookalike would then map to a source the compiler wrote - a wrong module, not an arbitrary file. A copy reached
  // through a root spelled differently from the output directory (the Windows shape this branch exists for) still has
  // the output directory's own name in front of the marker, so requiring that name keeps the branch and drops the
  // lookalikes.
  const outDirName = normalizedOut.slice(normalizedOut.lastIndexOf("/") + 1).toLowerCase();
  const before = lowerId.slice(0, at);
  if (!outDirName || !(before === outDirName || before.endsWith(`/${outDirName}`))) {
    return null;
  }
  return isCopyKey(normalizedId.slice(at + 1));
}

function isCopyKey(key: string): string | null {
  if (!key.startsWith("server/imported/")) {
    return null;
  }
  // A key that climbs out of the copies is not one of them: it would resolve to something the compiler never wrote.
  if (key.split("/").includes("..")) {
    return null;
  }
  return key;
}
