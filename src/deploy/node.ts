import { createRequire } from "node:module";
import path from "node:path";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import {
  assertResuxServerManifest,
  assertRuntimeClientAsset,
  ensureResuxClientAssets,
  pathExists,
} from "./common.js";
import { pruneUnreachableRuntimeDependencies } from "./runtime-dependencies.js";
import type { DeployBuildContext, DeployTargetModule } from "./types.js";

/**
 * Whether the build said this app uses the image pipeline, or null when the artifact carries no such record.
 *
 * The build writes the fact into the server manifest, from the project walk it already runs, so this reads a decision
 * instead of making one: the grep that used to live here looked at six roots, and an app that renders images from a
 * server route was none of them, so it deployed without the optimizer and its image endpoint answered 501 behind a
 * green deploy.
 *
 * Null means an artifact from before the flag existed. That carries the optimizer, deliberately: 19 MB of insurance
 * against a dead endpoint is the right side to err on, and a reader who finds this and thinks to save the space should
 * note that the flag exists precisely so this branch is only ever taken by old artifacts.
 */
function buildRecordedImagePipelineUse(manifest: string): boolean | null {
  const match = /export const usesImagePipeline = (true|false);/.exec(manifest);
  if (!match) return null;
  return match[1] === "true";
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

/**
 * Where an installed package is, resolved the way Node resolves it.
 *
 * The package is not always at `<app root>/node_modules`: npm hoists it to the nearest `node_modules` above the app,
 * which is what a workspace or any app in a subdirectory of a repository has. Copying from the app-root path finds
 * nothing there and ships an artifact with no optimizer, on a deploy that reported success.
 */
async function resolveInstalledPackageRoot(appRoot: string, name: string): Promise<string | null> {
  const resolver = createRequire(path.join(appRoot, "package.json"));
  try {
    return path.dirname(resolver.resolve(`${name}/package.json`));
  } catch {
    // An install whose "exports" does not expose ./package.json: resolve the entry and walk up to its package root.
  }
  try {
    let current = path.dirname(resolver.resolve(name));
    while (true) {
      const manifest = path.join(current, "package.json");
      if (await pathExists(manifest)) {
        try {
          if ((JSON.parse(await readFile(manifest, "utf8")) as { name?: unknown }).name === name) {
            return current;
          }
        } catch {
          // A manifest that will not parse belongs to something else on the way up; keep walking.
        }
      }
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  } catch {
    // Not this one either: sharp's platform packages expose only ./sharp.node, so neither ./package.json nor the entry
    // resolves, and they are still installed where Node would look for them - found below.
  }
  // The directory Node would look for, walking up from the app root: the answer that does not depend on the package
  // publishing an entry point or an exports map a resolver can use.
  let directory = path.resolve(appRoot);
  while (true) {
    const candidate = path.join(directory, "node_modules", ...name.split("/"));
    if (await pathExists(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

async function copyImageOptimizer(appRoot: string, serverModules: string): Promise<string[]> {
  const copied: string[] = [];
  for (const name of imageOptimizerPackages()) {
    const from = await resolveInstalledPackageRoot(appRoot, name);
    if (!from) continue;
    const to = path.join(serverModules, ...name.split("/"));
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to, { recursive: true });
    copied.push(name);
  }
  // Said every time, not under a debug flag: what the deploy carried is the answer to "will the image endpoint work",
  // and a deploy that ships half an optimizer in silence is the failure this list makes visible.
  console.log(`[resux] deploy: image optimizer carried: ${copied.join(", ") || "(none)"}`);
  // sharp without its platform binary is a sharp that cannot load: the deploy would report success and the image
  // endpoint would fail on its first request. A store layout that keeps the binaries inside the framework's own
  // node_modules - pnpm's default - produces exactly that, so it is refused here, where the reason can be named.
  if (copied.includes("sharp")) {
    const binaries = imageOptimizerPackages().filter((name) => name.startsWith("@img/sharp"));
    const missing = binaries.filter((name) => !copied.includes(name));
    if (missing.length > 0) {
      throw new Error(
        `Resux node deployment carried sharp but not the native binary it needs (${missing.join(", ")}), so the image `
          + "endpoint would fail at request time. Nothing was deployed. This install keeps the platform packages where "
          + `the deploy cannot reach them - a pnpm store does that by default. Add ${missing.join(", ")} as a direct `
          + "dependency of the app, or set public-hoist-pattern[]=@img/* in .npmrc, and deploy again.",
      );
    }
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
  const manifestPath = path.join(context.appRoot, ".resux", "server", "manifest.mjs");
  const manifest = await readFile(manifestPath, "utf8").catch(() => "");
  const recordedImageUse = buildRecordedImagePipelineUse(manifest);
  const usesImages = recordedImageUse ?? true;
  const carriedOptimizer = usesImages ? await copyImageOptimizer(context.appRoot, serverModules) : [];
  // A build that recorded image use, deployed with none of the optimizer's packages reachable, ships an artifact whose
  // image endpoint answers 501 on its first request - and the deploy reports success. The silence is the defect here,
  // not the exit code: a deploy that succeeds today keeps succeeding, because refusing it is a behaviour decision that
  // belongs to the owner of the app, not to this step. What must not happen is that the first evidence is a broken image
  // in front of a visitor, so it is said here, loudly, naming the packages and where they were looked for.
  if (recordedImageUse === true && carriedOptimizer.length === 0) {
    console.warn(
      "[resux] deploy: this build recorded that the app uses the image pipeline, and none of the optimizer's packages "
        + `(${imageOptimizerPackages().join(", ")}) could be found from ${context.appRoot}. The artifact carries no `
        + "optimizer, so the image endpoint will answer 501 on its first request. The deploy succeeded and nothing was "
        + "changed. This is what a store layout that keeps those packages outside the walk from the app root looks like - "
        + "add them as direct dependencies of the app, or set public-hoist-pattern[] entries for them in .npmrc, and "
        + "deploy again.",
    );
  }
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

  // What a deploy ships is what the server reads. A map is not read, and on a minimal app the maps were 688 KB of a
  // 4,074 KB artifact.
  const maps = await moveServerSourceMaps(context.appRoot, path.join(context.appRoot, ".output", "server"));
  if (maps.count > 0) {
    console.log(
      `[resux] deploy: moved ${maps.count} source map file${maps.count === 1 ? "" : "s"} (${Math.round(maps.bytes / 1024)} KB) out of .output/server into .output/sourcemaps/server, so the node artifact does not carry them. Keep that directory with the build if you read production stack traces.`,
    );
  }
}

/**
 * A source map is a debugging aid, not something a server reads while it serves. Measured on a minimal app, the maps
 * were 688 KB of a 4,074 KB node artifact. They move out of the artifact into `.output/sourcemaps/server`, with the same
 * relative paths, so the artifact is smaller and a production stack trace can still be read against the code that
 * produced it.
 */
export async function moveServerSourceMaps(
  appRoot: string,
  serverRoot: string,
): Promise<{ count: number; bytes: number; target: string }> {
  const target = path.join(appRoot, ".output", "sourcemaps", "server");
  const pending = [serverRoot];
  let count = 0;
  let bytes = 0;
  while (pending.length > 0) {
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        // A dependency's own maps are its business, not the artifact's.
        if (entry.name !== "node_modules") pending.push(file);
        continue;
      }
      if (!entry.name.endsWith(".map")) continue;
      const size = await stat(file).then((value) => value.size).catch(() => 0);
      const destination = path.join(target, path.relative(serverRoot, file));
      await mkdir(path.dirname(destination), { recursive: true });
      try {
        await rename(file, destination);
      } catch {
        // A cross-device move cannot rename, and the artifact is on the other side of it.
        await copyFile(file, destination);
        await rm(file, { force: true });
      }
      count += 1;
      bytes += size;
    }
  }
  return { count, bytes, target };
}

export const nodeDeployModule: DeployTargetModule = {
  target: "node",
  presetAliases: ["node-server", "node", "node_cluster", "node-cluster"],
  outputLabel: ".output",
  inferPreset: () => "node-server",
  postBuild,
};
