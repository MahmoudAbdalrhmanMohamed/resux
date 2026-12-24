import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { contentScanSkipReasonFor } from "../halal-core/scanner/scanContent.js";
import { getGitignoredPaths } from "../halal-core/scanner/scanProject.js";

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/");
}

/**
 * True when the project wrote the specifier as a path: relative, absolute, or a file URL. Anything else is a package
 * name, and a package is judged by the dependency scan rather than by the content scan.
 */
function isPathSpecifier(source: string): boolean {
  return source === "." || source === ".."
    || source.startsWith("./") || source.startsWith("../")
    || source.startsWith("file://") || path.isAbsolute(source);
}

/**
 * True when the specifier is a root-relative URL path: one leading separator, and neither a file URL nor a
 * protocol-relative `//host` reference. The compiler writes these for the client modules it emits, and they name a file
 * inside the project rather than a path on a drive.
 */
function isRootRelativeSpecifier(source: string): boolean {
  return (source.startsWith("/") || source.startsWith("\\"))
    && !source.startsWith("//")
    && !source.startsWith("\\\\");
}

/** True when a path sits inside some `node_modules` directory, inside the project or anywhere else. */
function isInsideNodeModules(value: string): boolean {
  return normalizePath(value).includes("/node_modules/");
}

/**
 * A path as the filesystem spells it: resolved against the working directory, and realpathed when it exists.
 *
 * Two spellings of one directory compare as different strings and are the same directory: a Windows short name and its
 * long name, a drive letter in the other case, a junction, a temp path reached through either. A containment test on
 * the strings then calls a file inside the project outside it, which is what made the guard refuse the dev server's own
 * generated modules on Windows. Canonicalising both sides is what makes the comparison about the directory.
 */
function canonicalPath(value: string): string {
  const resolved = path.resolve(value);
  try {
    // `realpathSync.native` is the platform's own realpath. On Windows the JavaScript implementation resolves links and
    // junctions but leaves an 8.3 short name alone, so one directory comes back as `C:\Users\RUNNER~1\...` from one
    // side and `C:\Users\runneradmin\...` from the other, and no containment test on those strings can agree. The
    // native call expands the short name, which is what makes both sides name the same directory.
    return realpathSync.native ? realpathSync.native(resolved) : realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/**
 * The file a root-relative specifier names inside the project: exactly one leading separator is dropped and the rest is
 * joined to the project root.
 *
 * A join, never a resolve. `path.resolve` discards everything before an argument that is rooted, and on Windows a
 * leading separator makes a specifier rooted, so `path.resolve(appRoot, "/handlers/m0.mjs")` answers
 * `C:\handlers\m0.mjs`: the build's own file, outside the project. Exported so the rule can be tested as a rule on
 * every platform, because the resolve form gives the right answer on POSIX and only Windows disagrees.
 */
export function rootRelativeSpecifierPath(projectRoot: string, source: string): string {
  const withoutSeparator = source.replace(/^[/\\]/, "");
  return canonicalPath(path.join(projectRoot, withoutSeparator));
}

/**
 * True when `target` is `boundary` or sits inside it, decided by the platform's own rules: `path.relative` answers with
 * `..` (or a `..` prefix) for a path above the boundary, with an absolute path when the two are on different drives,
 * and with an empty string for the boundary itself. No separator is assumed and no case is folded by hand.
 */
function isWithin(boundary: string, target: string): boolean {
  let from = canonicalPath(boundary);
  let to = canonicalPath(target);
  if (process.platform === "win32") {
    // Windows filesystems are case-insensitive, and the two spellings of one directory can differ in the case of a drive
    // letter or a user name. Comparing folded copies is the only way both are the same directory.
    from = from.toLowerCase();
    to = to.toLowerCase();
  }
  const relative = path.relative(from, to);
  return relative === ""
    || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

/** True when the path is a file the filesystem can resolve. */
function existsOnDisk(value: string): boolean {
  try {
    realpathSync(value);
    return true;
  } catch {
    return false;
  }
}

/** Module extensions this build inlines. A file of one of these kinds is content the Halal scan has to have read. */
const INLINED_MODULE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue"]);

/**
 * Refuses to inline a module the Halal content scan never reads.
 *
 * A page that imports `../shared/label`, where `shared/label.ts` is a symlink out of the project (or into a folder the
 * project's .gitignore excludes), used to build: the module was bundled and shipped while the scan read nothing and the
 * report said the project was clean. This is the same rule the `.json` guard already applies to data files, extended to
 * every module the build inlines, and it is checked on the resolved id so it covers an import, a component and anything
 * else that reaches the bundler.
 */
export function halalInlinedModuleGuard(
  root: string,
  outDir: string,
  violations: string[],
  mode: "collect" | "throw" = "collect",
) {
  // The root and the output directory stay as they were handed in, and every comparison canonicalises both sides through
  // the same helper at the moment it compares. Canonicalising one side at startup and the other later is what let a root
  // and a file name the same directory in two spellings and be judged apart.
  const projectRootInput = root;
  const outDirInput = outDir;
  const projectRoot = canonicalPath(projectRootInput);
  const gitignored = getGitignoredPaths(projectRoot);
  // Every module this build has resolved from a package. A package's own relative imports are the package, and the
  // dependency scan judges a package as a whole, so nothing inside one is this guard's finding. The set is needed
  // because a linked package's real path is outside node_modules: `npm link`, pnpm and a packed tarball all put the
  // framework itself there, and its `dist/fonts/index.js` imports `../core/text.js` like any package does.
  const dependencyModules = new Set<string>();
  const rememberDependency = (value: string): void => {
    const id = value.split("?")[0];
    if (!id) {
      return;
    }
    dependencyModules.add(id);
    dependencyModules.add(canonicalPath(id));
  };
  // The directory a resolved module belongs to as a package: the nearest ancestor holding a package.json. Remembering
  // the package rather than the one module is what makes "a package's own relative imports are the package" hold past
  // the first hop. A linked package's `dist/fonts/index.js` imports `./scan.js`, and `scan.js` imports
  // `../security/guarded-fetch.js`; only the entry was remembered, so the second hop was judged as if the project had
  // written it and the build refused a module inside a dependency. Nothing inside a package root is project content:
  // the dependency scan judges a package as a whole.
  const packageRoots = new Set<string>();
  const packageRootCache = new Map<string, string | null>();
  const packageRootOf = (file: string): string | null => {
    let dir = path.dirname(canonicalPath(file));
    const walked: string[] = [];
    for (;;) {
      const cached = packageRootCache.get(dir);
      if (cached !== undefined) {
        for (const seen of walked) {
          packageRootCache.set(seen, cached);
        }
        return cached;
      }
      walked.push(dir);
      // A package's root is its own package.json, never an ancestor's. The walk stops at a node_modules boundary, so a
      // directory inside an install that has no manifest of its own cannot borrow the one above it, and a root that
      // turns out to be the project or one of its ancestors is refused below: that is the project's own directory
      // tree, not a package.
      if (path.basename(dir) === "node_modules") {
        for (const seen of walked) {
          packageRootCache.set(seen, null);
        }
        return null;
      }
      if (existsOnDisk(path.join(dir, "package.json"))) {
        const root = canonicalPath(dir);
        const answer = isWithin(root, projectRoot) ? null : root;
        for (const seen of walked) {
          packageRootCache.set(seen, answer);
        }
        return answer;
      }
      const parent = path.dirname(dir);
      if (parent === dir) {
        for (const seen of walked) {
          packageRootCache.set(seen, null);
        }
        return null;
      }
      dir = parent;
    }
  };
  const rememberPackageRoot = (value: string): void => {
    const id = value.split("?")[0];
    if (!id || !path.isAbsolute(id)) {
      return;
    }
    const root = packageRootOf(id);
    if (root) {
      packageRoots.add(root);
    }
  };
  const isInsidePackageRoot = (value: string): boolean => {
    if (packageRoots.size === 0) {
      return false;
    }
    const real = canonicalPath(value);
    // A project that happens to live inside a linked package's directory is still the project: the guard judges it.
    if (isWithin(projectRoot, real)) {
      return false;
    }
    for (const root of packageRoots) {
      if (isWithin(root, real)) {
        return true;
      }
    }
    return false;
  };
  const isDependencyModule = (value: string): boolean => {
    if (!value) {
      return false;
    }
    return dependencyModules.has(value)
      || isInsideNodeModules(value)
      || isInsideNodeModules(canonicalPath(value))
      || isInsidePackageRoot(value);
  };
  return {
    name: "resux:halal-inlined-module",
    enforce: "pre" as const,
    async resolveId(
      this: { resolve: (source: string, importer?: string, options?: { skipSelf?: boolean }) => Promise<{ id: string } | null> },
      source: string,
      importer?: string,
    ) {
      if (!importer || !source || source.startsWith("\0")) {
        return null;
      }
      // The guard is for the project's own source. An importer that is itself inside a dependency is the dependency
      // talking, including the relative imports it makes inside itself, so nothing here is this guard's finding.
      if (isDependencyModule(importer.split("?")[0])) {
        return null;
      }
      // A package name is not this guard's business either. Where a package really lives depends on how it was
      // installed: npm link, a pnpm store, a workspace install and a packed tarball all put the real path outside the
      // app root, and the framework itself is imported that way by the deployment fixtures. Resolving it once records
      // it, so its own internal imports are exempt below.
      if (!isPathSpecifier(source)) {
        const packageEntry = await this.resolve(source, importer, { skipSelf: true });
        if (packageEntry) {
          rememberDependency(packageEntry.id);
          rememberPackageRoot(packageEntry.id);
        }
        return null;
      }
      // A root-relative specifier is a URL path, not a filesystem path. On Windows path.resolve treats a leading
      // separator as absolute on the current drive, so the file the compiler wrote inside the project lands outside it
      // and the guard refuses the build's own output. Resolve it against the project root first, then canonicalise it
      // like any other id; the bundler still answers for a root-relative path that names nothing in the project.
      let id: string | null = null;
      if (isRootRelativeSpecifier(source)) {
        const candidate = rootRelativeSpecifierPath(projectRoot, source);
        if (existsOnDisk(candidate)) {
          id = candidate;
        }
      }
      if (!id) {
        const resolved = await this.resolve(source, importer, { skipSelf: true });
        if (!resolved) {
          return null;
        }
        id = resolved.id.split("?")[0];
      }
      if (!path.isAbsolute(id) || !INLINED_MODULE_EXTENSIONS.has(path.extname(id).toLowerCase())) {
        return null;
      }
      if (!existsOnDisk(id)) {
        // A specifier the bundler did not turn into a file, such as a URL path it serves from memory, has no content to
        // judge. A genuinely missing module is the bundler's to report, not this guard's.
        return null;
      }
      const realId = canonicalPath(id);
      if (isInsideNodeModules(id) || isInsideNodeModules(realId)) {
        // A dependency is judged by the dependency scan, not by the content scan.
        rememberDependency(id);
        rememberPackageRoot(realId);
        return null;
      }
      if (isWithin(outDirInput, id)) {
        // This build's own output: the runtime, the emitted client modules, the staged files. The scan skips the build
        // directory by rule, and refusing the framework's own generated modules would refuse every project.
        return null;
      }
      let reason: string | null;
      try {
        reason = contentScanSkipReasonFor(canonicalPath(projectRootInput), realId, gitignored);
      } catch {
        // A path that cannot be resolved is not this guard's finding: the bundler reports it.
        return null;
      }
      if (!reason) {
        return null;
      }
      // Recorded rather than thrown: a throw here becomes "Build failed with 2 errors:" with the reason buried in
      // vite's aggregate. The build stops after it, with the sentence intact.
      // The importer as the project sees it, and the specifier exactly as the project wrote it: a URL path or a package
      // name is not a filesystem path, and rewriting one into a relative path is what made the sentence unreadable.
      const importerLabel = normalizePath(path.relative(canonicalPath(projectRootInput), canonicalPath(importer.split("?")[0])));
      // A file URL is made relative as it was spelled, not as it resolves: the reader needs the path they wrote, and
      // the real path is what the sentence's reason already describes.
      const sourceLabel = source.startsWith("file://")
        ? normalizePath(path.relative(canonicalPath(projectRootInput), fileURLToPath(source)))
        : source;
      const message =
        `[resux] ${importerLabel} imports "${sourceLabel}", a module Halal Core does not scan: ${reason}. `
        + "Halal Core does not inline a module the content scan never reads, because the build would ship content its report calls clean. "
        + "Move the file into the project and out of an ignored folder, or import it from a path the scan reads.";
      if (mode === "throw") {
        // The dev server has no post-build step to stop at, so the request itself fails with the sentence.
        throw new Error(message);
      }
      if (!violations.includes(message)) {
        violations.push(message);
      }
      return null;
    },
  };
}

/**
 * The dev server's copy of the guard. `resux dev` has no post-build step to stop at, so this one fails the request
 * itself with the sentence the build would have printed. Same plugin, same message: a dev verdict never says allowed
 * for a module the build refuses.
 */
export function createDevHalalInlinedModuleGuard(root: string, outDir: string) {
  return halalInlinedModuleGuard(root, outDir, [], "throw");
}
