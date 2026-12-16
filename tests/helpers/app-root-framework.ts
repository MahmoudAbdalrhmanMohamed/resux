import { mkdir, symlink } from "node:fs/promises";
import path from "node:path";

/**
 * Puts the framework at an app root the way an install does, for a harness that scaffolds an app without installing.
 *
 * The built server imports its island chunks at request time, and those chunks name vue through the framework's own
 * subpaths ("resuxjs/vue-runtime", "resuxjs/vue-server-renderer") so the artifact stays relocatable and an isolated
 * installer's app root can resolve them. A scaffolded app with no node_modules has no resuxjs to resolve them through,
 * so the island is served client-only there - a property of the harness, not of an installed app. This links the
 * checkout in as `resuxjs`, which is the package an app installs.
 */
export async function linkFrameworkIntoAppRoot(appRoot: string, frameworkRoot = process.cwd()): Promise<void> {
  const nodeModules = path.join(appRoot, "node_modules");
  await mkdir(nodeModules, { recursive: true });
  await symlink(frameworkRoot, path.join(nodeModules, "resuxjs"), "dir");
}
