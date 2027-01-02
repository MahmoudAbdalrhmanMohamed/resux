import { realpathSync } from "node:fs";
import path from "node:path";

/**
 * A path with forward slashes on every platform, so one form reaches the decisions below and the ids a bundler is handed.
 *
 * @internal
 */
export function normalizePath(value: string): string {
  return value.replaceAll("\\", "/");
}

/**
 * `\\?\UNC\server\share` and `\\?\C:\path` are the extended-length spellings of `\\server\share` and `C:\path`.
 * Kept separate from the resolution so it can be tested where the prefix does not exist.
 *
 * @internal
 */
export function stripExtendedLengthPrefix(value: string): string {
  return value.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}

/**
 * Whether a project-relative path names something inside the project.
 *
 * The argument is the normalised (forward-slash) form `projectRelativePath` returns, so the needle is "../" and not
 * `..${path.sep}`: on Windows `path.sep` is a backslash, and testing a backslash needle against a forward-slash value
 * never matches - an import that resolved outside the project then reads as inside it and its web path is emitted as
 * `/../shared/x.ts`. One form throughout, rather than a native relative for the decision and a normalised one for the URL.
 *
 * @internal
 */
export function isInsideProjectRelative(relative: string): boolean {
  // Both separators, the way src/security/path-boundary.ts guards its own boundary: the value here is normalised, but a
  // guard that only knows the separator of the machine it runs on is the bug this replaces, and testing both means the
  // answer does not depend on which form it is handed.
  return (
    relative === ""
    || (relative !== ".."
      && !relative.startsWith("../")
      && !relative.startsWith("..\\")
      && !path.isAbsolute(relative))
  );
}

/**
 * A path relative to the project root, with both sides in the resolved spelling.
 *
 * `path.relative` between two spellings of one tree does not give the path inside it: a root reached through a symlink
 * and a file resolved through it are `../../<link name>/shared/x.ts` apart, which reads as "outside the project" and, as
 * a key under `server/imported*`, writes the copy outside the directory it belongs in. Every place that turns a file
 * into a project-relative path goes through here, so one spelling on both sides is the rule rather than a habit.
 *
 * @internal
 */
export function projectRelativePath(projectRoot: string, target: string, cache?: Map<string, string>): string {
  return normalizePath(
    path.relative(canonicalModuleIdentityPath(projectRoot, cache), canonicalModuleIdentityPath(target, cache)),
  );
}

/**
 * A path in the platform's own resolved spelling, for the module-identity map's keys.
 *
 * One file has more than one spelling and two spellings are two keys, so both sides of the lookup go through this. Which
 * spelling to settle on is not a free choice: it has to be one the platform itself produces for both sides, and the
 * platform's own resolution is the only call that does that - `realpathSync.native` expands a Windows 8.3 short name to
 * the long one, follows a junction or a symlink to its target, and returns an extended-length `\\?\` form in the cases
 * where the path needs one (stripped below, because an id carrying that prefix is not an id the bundler asked about). The
 * JavaScript `realpathSync` is the fallback: it follows links but leaves a short name short, which is how a root that is
 * both short-named and linked produced two keys.
 *
 * This is the KEY side only. The id handed back to the bundler must stay in the spelling the bundler uses, so
 * `resolveImportedModuleSource` rebuilds the answer from the id it was asked about rather than returning a path in this
 * form.
 *
 * @internal
 */
export function canonicalModuleIdentityPath(value: string, cache?: Map<string, string>): string {
  const cached = cache?.get(value);
  if (cached !== undefined) {
    return cached;
  }
  let resolved = value;
  try {
    resolved = typeof realpathSync.native === "function" ? realpathSync.native(value) : realpathSync(value);
  } catch {
    try {
      resolved = realpathSync(value);
    } catch {
      // A path that does not exist yet keeps its spelling; the copy it names is written later.
    }
  }
  const withoutPrefix = path.sep === "\\" ? stripExtendedLengthPrefix(resolved) : resolved;
  const spelling = normalizePath(withoutPrefix);
  cache?.set(value, spelling);
  return spelling;
}
