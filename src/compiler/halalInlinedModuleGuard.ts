import { realpathSync } from "node:fs";
import path from "node:path";
import { isPathWithinBoundary } from "../security/path-boundary.js";
import { contentScanSkipReasonFor } from "../halal-core/scanner/scanContent.js";
import { getGitignoredPaths } from "../halal-core/scanner/scanProject.js";

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/");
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
  const projectRoot = realpathSync(root);
  const realOutDir = realpathSync(outDir);
  const gitignored = getGitignoredPaths(projectRoot);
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
      const resolved = await this.resolve(source, importer, { skipSelf: true });
      if (!resolved) {
        return null;
      }
      const id = resolved.id.split("?")[0];
      if (!path.isAbsolute(id) || !INLINED_MODULE_EXTENSIONS.has(path.extname(id).toLowerCase())) {
        return null;
      }
      if (normalizePath(id).includes("/node_modules/")) {
        // A dependency is judged by the dependency scan, not by the content scan.
        return null;
      }
      if (isPathWithinBoundary(realOutDir, id)) {
        // This build's own output: the runtime, the emitted client modules, the staged files. The scan skips the build
        // directory by rule, and refusing the framework's own generated modules would refuse every project.
        return null;
      }
      let reason: string | null;
      try {
        reason = contentScanSkipReasonFor(projectRoot, id, gitignored);
      } catch {
        // A path that cannot be resolved is not this guard's finding: the bundler reports it.
        return null;
      }
      if (!reason) {
        return null;
      }
      // Recorded rather than thrown: a throw here becomes "Build failed with 2 errors:" with the reason buried in
      // vite's aggregate. The build stops after it, with the sentence intact.
      const importerLabel = normalizePath(path.relative(projectRoot, importer.split("?")[0]));
      const sourceLabel = source.startsWith("file://") ? normalizePath(path.relative(projectRoot, source.slice("file://".length))) : source;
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
