import path from "node:path";
import { cp, mkdir, readFile, readdir, stat } from "node:fs/promises";
import {
  assertResuxServerManifest,
  assertRuntimeClientAsset,
  ensureResuxClientAssets,
  pathExists,
} from "./common.js";
import { pruneUnreachableRuntimeDependencies } from "./runtime-dependencies.js";
import type { DeployBuildContext, DeployTargetModule } from "./types.js";

/**
 * Whether this app asks for the image pipeline.
 *
 * `/__resux/image` is wired into the server runtime for every app, so the route's presence says nothing about use. The
 * app's own source does: a page or component that calls `useResuxImage` or renders `<ResuxImage>` is the statement that
 * this build transforms images, and it is the closest marker to the truth - the client bundle carries the image helper
 * in every app, and a config flag would miss the app that renders images without setting one.
 */
async function appUsesImagePipeline(appRoot: string): Promise<boolean> {
  const roots = ["pages", "components", "layouts", "islands", "app.vue", "error.vue"];
  const pattern = /useResuxImage|<ResuxImage|resuxImage\(/;
  const pending = roots.map((entry) => path.join(appRoot, entry));
  while (pending.length > 0) {
    const target = pending.pop()!;
    const stats = await stat(target).catch(() => null);
    if (!stats) continue;
    if (stats.isDirectory()) {
      for (const entry of await readdir(target)) pending.push(path.join(target, entry));
      continue;
    }
    if (!/\.(vue|ts|js|mjs|tsx|jsx)$/.test(target)) continue;
    const source = await readFile(target, "utf8").catch(() => "");
    if (pattern.test(source)) return true;
  }
  return false;
}

/**
 * The packages `sharp` needs to run here: itself, its own dependencies, and the one platform binary pair this host
 * uses. The install carries a binary for every platform it might run on; a deploy ships one host's, which is 19 MB
 * instead of 41.
 */
function imageOptimizerPackages(): string[] {
  const platform = process.platform === "win32" ? "win32" : process.platform;
  const arch = process.arch;
  const packages = ["sharp", "@img/colour", "detect-libc", "semver"];
  const binary = `@img/sharp-${platform}-${arch}`;
  packages.push(binary);
  if (platform !== "win32") {
    packages.push(`@img/sharp-libvips-${platform}-${arch}`);
  }
  return packages;
}

async function copyImageOptimizer(appRoot: string, serverModules: string): Promise<string[]> {
  const copied: string[] = [];
  for (const name of imageOptimizerPackages()) {
    const from = path.join(appRoot, "node_modules", ...name.split("/"));
    if (!(await pathExists(from))) continue;
    const to = path.join(serverModules, ...name.split("/"));
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to, { recursive: true });
    copied.push(name);
  }
  return copied;
}

async function postBuild(context: DeployBuildContext): Promise<void> {
  await ensureResuxClientAssets(context.appRoot, [
    {
      root: path.join(context.appRoot, ".output"),
      target: path.join(context.appRoot, ".output", "public", "__resux"),
    },
  ], context.outDir);

  await assertResuxServerManifest(context.appRoot, context.outDir);
  await assertRuntimeClientAsset(path.join(context.appRoot, ".output", "public"));
  const serverEntry = path.join(context.appRoot, ".output", "server", "index.mjs");
  if (!(await pathExists(serverEntry))) {
    throw new Error("Resux node deployment output is missing .output/server/index.mjs.");
  }

  // An app that renders images needs the optimizer at request time; one that does not must not pay 19 MB for it. The
  // route exists either way, and the runtime says what to do when it is called without the optimizer present.
  const serverModules = path.join(context.appRoot, ".output", "server", "node_modules");
  const usesImages = await appUsesImagePipeline(context.appRoot);
  const carriedOptimizer = usesImages ? await copyImageOptimizer(context.appRoot, serverModules) : [];
  if (process.env.RESUX_PRUNE_DEBUG) {
    console.error("[deploy-debug] image pipeline used:", usesImages, "carried:", carriedOptimizer.join(","));
  }

  // The bundler copies what the tree imports, and the framework's own package brings its declared dependencies with it.
  // What a function may carry is what its runtime entry reaches: measured, a function without typescript boots in 61 ms
  // instead of 350 and serves the same page.
  await pruneUnreachableRuntimeDependencies({
    appRoot: context.appRoot,
    serverRoot: path.join(context.appRoot, ".output", "server"),
    entryFiles: [
      serverEntry,
      path.join(context.appRoot, ".output", "server", "node_modules", "resuxjs", "dist", "node.js"),
      path.join(context.appRoot, ".output", "server", "node_modules", "resuxjs", "dist", "runtime", "index.js"),
    ],
    keep: carriedOptimizer,
  });
}

export const nodeDeployModule: DeployTargetModule = {
  target: "node",
  presetAliases: ["node-server", "node", "node_cluster", "node-cluster"],
  outputLabel: ".output",
  inferPreset: () => "node-server",
  postBuild,
};
