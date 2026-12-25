import { existsSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * What resolving an installed package found. Three answers, not two, because the callers act differently on each:
 *
 * - `found`: the package resolves and its manifest is readable; `root` is the package directory, realpath'd (see
 *   `canonicalRoot`). `rootCanonical` says whether the platform's own realpath answered: a consumer that compares the
 *   root to a realpath must not compare one it could not canonicalise, because on Windows that root can still be the 8.3
 *   short form, which is a different string for the same directory.
 * - `absent`: nothing resolves under that name, so there is nothing to read and a caller skips it.
 * - `unreadable`: the package is installed and its manifest cannot be parsed. A caller must not treat this as absent -
 *   a dependency judged absent is skipped silently, while one that is present and unreadable is judged by its name
 *   alone, and that is exactly the case a report has to show. `root` is the install's directory, realpath'd like every
 *   other root here, when it can be found:
 *   the manifest will not parse, the package is still there, and a caller that needs the directory (the compiler's
 *   subpath check) gets the same answer as one that only needs the failure. `manifestPath` is the file Node named in
 *   its error, or null when it named none.
 *
 * The package is not always at `<app root>/node_modules/<name>`: npm hoists it to the nearest `node_modules` above the
 * app, which is what a workspace or any app in a subdirectory of a repository has. Resolution goes through Node so a
 * hoisted install, an exports map and a store layout all answer the same way they will at run time.
 *
 * Synchronous on purpose: the callers are a bundler callback and a copy loop over a handful of names, and a few stats
 * are cheaper than threading a promise through either.
 */
export type InstalledPackage =
  | { status: "found"; root: string; rootCanonical: boolean }
  | { status: "absent" }
  | { status: "unreadable"; root: string | null; rootCanonical: boolean; manifestPath: string | null; error: Error };

/**
 * The path to show for a file inside an install, in one normalised form: forward slashes, relative to the app root when
 * it sits inside it, absolute when it does not - a hoisted install is above the app root, and a relative path there
 * would be a row of "../" the reader has to resolve in their head.
 *
 * One place, because every report that names an installed file goes through it: the halal finding, the deploy's carried
 * list and the compiler's warning describe the same file, and three of them would drift.
 *
 * Both sides are normalised and canonicalised before they are compared, which is what the Windows failures were: a
 * resolved location can arrive as a file URL, or with the \\?\ namespace prefix, and either one defeats a comparison
 * against a plain root - and an app root in the 8.3 short form against a target in the long one makes relative() escape
 * with ".." for a file that sits inside the app root, so a relative path is reported as an absolute one.
 * The namespace is stripped first, a file URL is converted with fileURLToPath, and the comparison runs under Windows
 * rules whenever either side is a Windows path - so C:\Users\X and c:\users\x are the same place, and the synthetic
 * cases can be proved on any platform.
 */
export function describeInstalledPath(appRoot: string, target: string): string {
  // Both sides are canonicalised before they are compared. A caller can hand the app root in the 8.3 short form a Windows
  // temp path arrives in while the target is already the long form, and relative() between the two escapes with ".."
  // for a file that sits inside the app root - the same directory, two strings, and the reader gets an absolute path
  // where a relative one was meant. A path that cannot be canonicalised is compared as it arrived.
  const root = canonicalRoot(appRoot).path;
  const filePath = canonicalRoot(target).path;
  const rules = isWindowsPath(root) || isWindowsPath(filePath) ? path.win32 : path.posix;
  const relative = rules.relative(root, filePath);
  const inside = relative.length > 0 && !relative.startsWith("..") && !rules.isAbsolute(relative);
  return (inside ? relative : filePath).split(/[\\/]/).join("/");
}

/**
 * A filesystem path for a location that may arrive as a file URL or a namespaced Windows path.
 *
 * The namespace is stripped before anything else: `\\?\C:\dir` is `C:\dir`, and `\\?\UNC\server\share` is
 * `\\server\share`. A file URL goes through fileURLToPath; on a platform whose fileURLToPath leaves the drive letter
 * behind a slash - `file:///C:/x` on POSIX gives `/C:/x` - that slash is dropped so the same URL describes the same
 * file everywhere, which is what makes the synthetic Windows cases testable off Windows.
 */
export function toFilesystemPath(target: string): string {
  let value = target;
  if (/^file:\/\//i.test(value)) {
    try {
      const asPath = fileURLToPath(value);
      value = /^\/[A-Za-z]:[\\/]/.test(asPath) ? asPath.slice(1) : asPath;
    } catch {
      // Not a URL this platform can read; the caller gets the string it passed and can see what it is.
    }
  }
  // The marker is matched without case: Windows writes UNC uppercase and Node's own resolution produces uppercase, so
  // this shape arrives only through a path handed over by another tool - and the generic namespace strip below would
  // turn `\\?\unc\server\share` into `unc\server\share`, a relative-looking path for something on a share.
  if (/^\\\\\?\\unc\\/i.test(value)) {
    return "\\\\" + value.slice(8);
  }
  if (value.startsWith("\\\\?\\")) {
    return value.slice(4);
  }
  return value;
}

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

/**
 * The canonical form of a path: the realpath of it, or of its deepest existing ancestor with the rest re-appended.
 *
 * Exported for the tests, and for any caller that has to compare a path against what this module reports. The suite had
 * no single way to do that, which is why one change that canonicalises paths turned four separate comparisons red on a
 * runner: each one built its expectation from the raw path it happened to hold. A test that expects a path this module
 * produced should build the expectation the same way this module does.
 */
export function canonicalInstalledPath(value: string): string {
  return canonicalRoot(value).path;
}

/**
 * The install's directory in the one form a caller can compare, and whether it really is that form.
 *
 * Windows answers the same directory two ways - `C:\Users\RUNNER~1\AppData\...` and `C:\Users\runneradmin\AppData\...` -
 * depending on which API produced the string, and a root that is not realpath'd is a root the compiler and the deploy
 * compare wrongly, because both compare a resolved root against a realpath. The namespace prefix and a file URL are
 * stripped first, the same way `describeInstalledPath` reads a path.
 *
 * A path that does not exist is resolved through its deepest existing ancestor, with the rest re-appended. The compiler's
 * warning is built from paths that are looked for and therefore usually absent, and a missing path left in its raw form
 * is compared against a canonical app root - the same directory, two spaces, and the row flips from relative to absolute
 * because the file is not there yet.
 *
 * `canonical` is the OS's own realpath answering, nothing less. The JavaScript realpath resolves links but leaves an 8.3
 * short name alone on Windows, so it cannot promise the form this exists for: when it is the one that answered, or when
 * nothing could, the caller gets a usable path and the truth that it is not comparable. A consumer that compares roots
 * has to honour that - a comparison against a short form fails for a directory that is right there, or passes for one
 * that is not.
 */
function canonicalRoot(directory: string): { path: string; canonical: boolean } {
  const target = toFilesystemPath(directory);
  const rules = isWindowsPath(target) ? path.win32 : path.posix;
  // `realpathSync.native` is the platform's own realpath; the guard is for a runtime that does not have it, which is
  // also why the JavaScript call below stays.
  if (realpathSync.native) {
    const viaNative = resolveThroughDeepestAncestor(target, rules, (value) => realpathSync.native(value));
    if (viaNative) return { path: viaNative, canonical: true };
  }
  const viaJavaScript = resolveThroughDeepestAncestor(target, rules, (value) => realpathSync(value));
  if (viaJavaScript) return { path: viaJavaScript, canonical: false };
  return { path: target, canonical: false };
}

/**
 * The realpath of a path, or of its deepest ancestor that exists with the rest of the path re-appended. Null only when
 * no ancestor resolves either, which for an absolute path means the root itself does not.
 */
function resolveThroughDeepestAncestor(
  target: string,
  rules: path.PlatformPath,
  realpath: (value: string) => string,
): string | null {
  const tail: string[] = [];
  let current = target;
  while (true) {
    try {
      return rules.join(realpath(current), ...tail);
    } catch {
      const parent = rules.dirname(current);
      if (parent === current) return null;
      tail.unshift(rules.basename(current));
      current = parent;
    }
  }
}

/**
 * Where a package is, resolved from a directory rather than from an app root.
 *
 * The app root is the usual anchor, and `resolveInstalledPackage` is this function called with it. A caller that resolves
 * a dependency from the package that requires it - the deploy's copy ladder does exactly that, walking a package's own
 * dependencies from the package it just copied, and resolving the framework's dependencies from the framework's own
 * location - needs the same answer anchored somewhere else. Two anchors, one ladder: a package sitting in the framework's
 * own node_modules is found by the second and not by the first, which is the layout that started this.
 */
export function resolveInstalledPackageFrom(anchorDirectory: string, name: string): InstalledPackage {
  const resolver = createRequire(path.join(anchorDirectory, "package.json"));
  try {
    const manifestPath = resolver.resolve(`${name}/package.json`);
    // Node read and parsed the manifest to resolve it, but a caller is about to read it again, so the read is checked
    // here rather than assumed: a file that resolved can still be unreadable a moment later.
    try {
      JSON.parse(readFileSync(manifestPath, "utf8"));
      const canonical = canonicalRoot(path.dirname(manifestPath));
      return { status: "found", root: canonical.path, rootCanonical: canonical.canonical };
    } catch (error) {
      return unreadable(anchorDirectory, name, manifestPath, error);
    }
  } catch (error) {
    const invalid = invalidPackageConfig(error);
    if (invalid) {
      return unreadable(anchorDirectory, name, invalid.manifestPath, error);
    }
    // Not this one: an install whose "exports" does not expose ./package.json resolves through its entry instead.
  }
  try {
    const entry = resolver.resolve(name);
    const root = findPackageRoot(name, path.dirname(entry));
    if (root) {
      const canonical = canonicalRoot(root);
      return { status: "found", root: canonical.path, rootCanonical: canonical.canonical };
    }
  } catch (error) {
    const invalid = invalidPackageConfig(error);
    if (invalid) {
      return unreadable(anchorDirectory, name, invalid.manifestPath, error);
    }
    // Not this one either: an install whose "exports" exposes neither ./package.json nor the entry itself - sharp's
    // platform packages expose only ./sharp.node - still sits where Node would look for it, so it is found below.
  }
  // The directory Node would look for, walking up from the app root: the one answer that does not depend on a package
  // publishing an entry point or an exports map a resolver can use.
  const directory = findInstalledPackageDirectory(anchorDirectory, name);
  if (!directory) return { status: "absent" };
  const manifestPath = path.join(directory, "package.json");
  try {
    JSON.parse(readFileSync(manifestPath, "utf8"));
    const canonical = canonicalRoot(directory);
    return { status: "found", root: canonical.path, rootCanonical: canonical.canonical };
  } catch (error) {
    return unreadable(anchorDirectory, name, manifestPath, error);
  }
}

/** The same answer, anchored on an app root: what almost every caller wants. */
export function resolveInstalledPackage(appRoot: string, name: string): InstalledPackage {
  return resolveInstalledPackageFrom(appRoot, name);
}

/**
 * Whether the directory Node would look in actually holds the package that was asked for.
 *
 * `node_modules/<name>` is a directory name, not an identity: a stale install, a hand-made link or a badly packed tarball
 * can put a different package there, and a caller that trusts the directory name copies or reads a package the app never
 * asked for. The entry path compares the manifest's name on the way up for exactly this reason; the directory walk is the
 * one answer that does not go through a resolver, so it compares here.
 *
 * A manifest that will not parse cannot be disproved, and the caller that reports an unreadable manifest needs its
 * location, so it counts as this package's directory. The read that follows reports the failure.
 */
function manifestNamesPackage(directory: string, name: string): boolean {
  const manifestPath = path.join(directory, "package.json");
  if (!existsSync(manifestPath)) return false;
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { name?: unknown };
    return manifest?.name === name;
  } catch {
    return true;
  }
}

/**
 * An install whose manifest will not parse. The directory is still an answer worth having: Node names the file it
 * refused in its error, and when it names none the package directory is the one Node would look in. It goes through
 * `canonicalRoot` like every other root this module returns, so a caller that compares it to a realpath gets one answer
 * whether the install parsed or not.
 */
function unreadable(appRoot: string, name: string, manifestPath: string | null, error: unknown): InstalledPackage {
  const directory = manifestPath ? path.dirname(manifestPath) : findInstalledPackageDirectory(appRoot, name);
  const canonical = directory ? canonicalRoot(directory) : null;
  return {
    status: "unreadable",
    root: canonical?.path ?? null,
    rootCanonical: canonical?.canonical ?? false,
    manifestPath,
    error: asError(error),
  };
}

function findInstalledPackageDirectory(appRoot: string, name: string): string | null {
  let current = appRoot;
  while (true) {
    const candidate = path.join(current, "node_modules", ...name.split("/"));
    if (manifestNamesPackage(candidate, name)) return candidate;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Node reports an unparseable package.json as ERR_INVALID_PACKAGE_CONFIG with the manifest path inside the message and
 * no `path` field, so the path is read out of the message. Without it the caller still knows the package is installed
 * and unreadable, which is the part that decides what to do.
 */
function invalidPackageConfig(error: unknown): { manifestPath: string | null } | null {
  if (typeof error !== "object" || error === null) return null;
  if ((error as { code?: unknown }).code !== "ERR_INVALID_PACKAGE_CONFIG") return null;
  const message = typeof (error as { message?: unknown }).message === "string" ? (error as { message: string }).message : "";
  const match = /^Invalid package config (.+?)\.?$/.exec(message);
  return { manifestPath: match ? match[1] : null };
}

function findPackageRoot(name: string, startDirectory: string): string | null {
  let current = startDirectory;
  while (true) {
    const manifest = path.join(current, "package.json");
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, "utf8")) as { name?: unknown }).name === name) {
          return current;
        }
      } catch {
        // A manifest that will not parse belongs to something else on the way up; keep walking.
      }
    }
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
