import path from "node:path";
import { readProjectBuildDir } from "./config.js";

/**
 * The build directory a project scan has to leave out, resolved the same way for every caller.
 *
 * The framework writes the client runtime, the server bundle and the manifests into the project's build directory. Read
 * as project content, that output is a review of code nobody wrote: a chunk that happens to carry a policy term blocks a
 * project whose own sources are clean. `check` and the build guard already leave it out; the review commands did not,
 * so the same project came out allowed from `check` and blocked from `explain`, and `verify-review` refused an approval
 * `check` would honour.
 *
 * A caller that already resolved the output directory passes it, and that value wins, because it is the directory this
 * run wrote or read. A caller that did not - the exported functions are called directly by project scripts and tests -
 * gets the directory the project declares in its own config, which is the same answer `resux build` uses.
 * @internal
 */
export function resolveScanBuildDir(appRoot: string, outDir?: string): string | undefined {
  if (outDir) {
    return path.relative(appRoot, outDir);
  }
  return readProjectBuildDir(appRoot) ?? undefined;
}
