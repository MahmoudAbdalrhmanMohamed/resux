import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { copyFile, cp, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { resolveInstalledPackage } from "../installed-package.js";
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
 * Whether a package sharp loads is in the artifact, asked the way Node will ask it: beside the other packages in the
 * artifact's node_modules, or nested in sharp's own node_modules, which sharp's copy carries with it.
 *
 * Asking what resolves from the app root is a different question, and it answered "missing" for packages that travel.
 * npm hoists a dependency to the top level and nests it inside its parent when versions conflict, and a store layout
 * keeps it beside the parent rather than inside it - so the copy can carry a package the app root cannot resolve, and
 * the artifact is the only place that answers what the server will actually load.
 */
function carriedInArtifact(serverModules: string, name: string): boolean {
  const sharpRoot = path.join(serverModules, "sharp");
  if (name === "sharp") return existsSync(path.join(sharpRoot, "package.json"));
  // Asked from sharp's own directory, the way the server will ask it when sharp loads: a dependency nested in sharp's
  // node_modules travels with sharp's copy, and a hoisted one was copied beside sharp.
  const resolver = createRequire(path.join(sharpRoot, "package.json"));
  for (const request of [`${name}/package.json`, name]) {
    try {
      // Bounded to the artifact on purpose: the artifact sits inside the app, so a resolver that walks up from it
      // reaches the app's own node_modules and would call a package carried that this deploy never copied.
      if (isInsideDirectory(serverModules, resolver.resolve(request))) return true;
    } catch {
      // A platform package exposes only its native module, so neither ./package.json nor its entry resolves; the two
      // directories Node would look in still answer below.
    }
  }
  return existsSync(path.join(sharpRoot, "node_modules", ...name.split("/"), "package.json"))
    || existsSync(path.join(serverModules, ...name.split("/"), "package.json"));
}

function isInsideDirectory(directory: string, target: string): boolean {
  const relative = path.relative(directory, target);
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Copy the optimizer's packages into the artifact, and refuse an artifact that would carry a sharp it cannot load.
 *
 * The install is resolved through `resolveInstalledPackage`, the same answer the compiler and the halal scan read: the
 * package is not always at `<app root>/node_modules`, and a copy step that reads the app-root path ships an artifact
 * with no optimizer on a deploy that reported success.
 */
export async function copyImageOptimizer(appRoot: string, serverModules: string): Promise<string[]> {
  const packages = imageOptimizerPackages();
  const copied: string[] = [];
  for (const name of packages) {
    // A package sharp already carries - nested in sharp's own node_modules - travels with sharp's copy: it is in the
    // artifact, so it needs no copy of its own and is not missing.
    if (carriedInArtifact(serverModules, name)) {
      copied.push(name);
      continue;
    }
    const installed = resolveInstalledPackage(appRoot, name);
    if (installed.status === "absent" || installed.root === null) continue;
    const to = path.join(serverModules, ...name.split("/"));
    await mkdir(path.dirname(to), { recursive: true });
    await cp(installed.root, to, { recursive: true });
    copied.push(name);
  }
  // Said every time, not under a debug flag: what the deploy carried is the answer to "will the image endpoint work",
  // and a deploy that ships half an optimizer in silence is the failure this list makes visible.
  console.log(`[resux] deploy: image optimizer carried: ${copied.join(", ") || "(none)"}`);
  // Every package sharp loads has to be in the artifact, not only the platform binary: sharp without its binary cannot
  // load, and a binary without @img/colour, detect-libc or semver cannot either. A store layout that keeps them beside
  // the framework's own node_modules - pnpm's default, where sharp's copy does not reach them - produces exactly that,
  // so it is refused here, where the reason can be named. Nested inside sharp they travel with sharp's copy and are not
  // missing; beside it in a store they are. Anything carried at all means the build said this app uses the image
  // pipeline, so a partial set is a deploy that reports success and then fails on the first request.
  if (copied.length > 0) {
    // Measured in the artifact, not in the list of what was copied: a nested package travels inside its parent and is
    // carried, and a package that is in neither place is missing however it was resolved.
    const missing = packages.filter((name) => !carriedInArtifact(serverModules, name));
    if (missing.length > 0) {
      const patterns = [...new Set(missing.map((name) => (name.startsWith("@img/") ? "@img/*" : name)))];
      const list = missing.join(", ");
      const hoist = patterns.map((pattern) => `public-hoist-pattern[]=${pattern}`).join(" ");
      throw new Error(
        `Resux node deployment carried sharp but not every package it loads (${list}), so the image endpoint would `
          + `fail at request time. Nothing was deployed. This install keeps ${missing.length === 1 ? "that package" : "those packages"} `
          + "where the deploy cannot reach them - a pnpm store does that by default. Add "
          + `${list} as ${missing.length === 1 ? "a direct dependency" : "direct dependencies"} of the app, or set ${hoist} `
          + "in .npmrc, and deploy again.",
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
  // A build that recorded image use, deployed with none of the optimizer's packages reachable, ships an artifact that
  // answers 501 to every image request that asks for a transform - and the deploy reports success. The silence is the
  // defect here, not the exit code: a deploy that succeeds today keeps succeeding, because refusing it is a behaviour
  // decision that belongs to the owner of the app, not to this step, and it would be wrong for the apps that work
  // without the optimizer. An image request that asks for no transform is served unchanged by the same endpoint, and an
  // app whose image URLs are built for another provider never reaches it at all, so "broken" is not true of every
  // deploy this catches. What must not happen is that the first evidence is a broken image in front of a visitor, so
  // what breaks and what does not is said here, loudly, naming the packages and where they were looked for.
  if (recordedImageUse === true && carriedOptimizer.length === 0) {
    console.warn(
      "[resux] deploy: this build recorded that the app uses the image pipeline, and none of the optimizer's packages "
        + `(${imageOptimizerPackages().join(", ")}) could be found from ${context.appRoot}. The artifact carries no `
        + "optimizer, so every image request that asks for a transform - a width, a height, a quality or a format - "
        + "answers 501, while a request that asks for none is served unchanged, and an app whose image URLs are built "
        + "for another provider never reaches this endpoint. The deploy succeeded and nothing was changed. This is what a "
        + "store layout that keeps those packages outside the walk from the app root looks like - add them as direct "
        + "dependencies of the app, or set public-hoist-pattern[] entries for them in .npmrc, and deploy again.",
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
