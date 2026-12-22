import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  assertRuntimeClientAsset,
  ensureResuxClientAssets,
  ensureResuxServerBundle,
  ensureResuxServerPayload,
  pathExists,
  readJsonRecord,
  writeJson,
} from "./common.js";
import { ensureResuxFrameworkRuntime } from "./framework-runtime.js";
import { collectServerRuntimeDependencyNames, pruneUnreachableRuntimeDependencies } from "./runtime-dependencies.js";
import { ensureResuxProductionReport } from "./production-report.js";
import {
  ensureRuntimeDependencyTrees,
  ensureServerRuntimeDependencyTrees,
} from "./runtime-dependencies.js";
import type {
  DeployBuildContext,
  DeployDetectionContext,
  DeployTargetModule,
} from "./types.js";

const SUPPORTED_NODE_VERSIONS = [22, 24, 26] as const;

type BuildOutputRoute = Record<string, unknown>;

interface BuildOutputConfig extends Record<string, unknown> {
  version?: unknown;
  routes?: unknown;
}

function parseMajorNodeVersion(version: string): number {
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  return Number.isNaN(major) ? 22 : major;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveVercelNodeRuntime(nodeVersion = process.versions.node): string {
  const systemNodeVersion = parseMajorNodeVersion(nodeVersion);
  const runtimeVersion =
    SUPPORTED_NODE_VERSIONS.find((version) => version >= systemNodeVersion)
    ?? SUPPORTED_NODE_VERSIONS[SUPPORTED_NODE_VERSIONS.length - 1];
  return `nodejs${runtimeVersion}.x`;
}

function resolveFallbackFunctionName(functionNames: string[]): string | null {
  if (functionNames.includes("__fallback.func")) {
    return "__fallback";
  }
  if (functionNames.includes("[...].func")) {
    return "[...]";
  }
  const fallback = functionNames.find((name) => name.endsWith(".func"));
  return fallback ? fallback.slice(0, -5) : null;
}

function isCatchAllRouteSrc(src: unknown): boolean {
  if (typeof src !== "string") {
    return false;
  }

  return src === "/(.*)" || src === "/(?:.*)" || /^\/\((?:\?:)?\.\*\)$/.test(src);
}

function routeDestIncludesFunctionName(route: Record<string, unknown>, functionName: string): boolean {
  if (typeof route.dest !== "string" || !functionName) {
    return false;
  }

  const normalizedDest = route.dest.startsWith("/") ? route.dest.slice(1) : route.dest;
  return normalizedDest === functionName;
}

function normalizeBuildOutputConfig(value: unknown): BuildOutputConfig {
  if (!isRecord(value)) {
    return {};
  }
  return value;
}

function isHeaderOnlyRoute(route: BuildOutputRoute): boolean {
  if (!isRecord(route)) {
    return false;
  }

  return (
    typeof route.src === "string"
    && isRecord(route.headers)
    && route.continue !== true
    && route.dest === undefined
    && route.handle === undefined
    && route.status === undefined
    && route.check === undefined
    && route.middlewarePath === undefined
  );
}

function normalizeRoute(route: BuildOutputRoute): BuildOutputRoute {
  if (isHeaderOnlyRoute(route)) {
    return { ...route, continue: true };
  }
  return route;
}

function isRunningInsideVercelContainer(appRoot: string): boolean {
  const normalizedRoot = appRoot.replace(/\\/g, "/");
  if (normalizedRoot.startsWith("/vercel/path")) {
    return true;
  }

  return (
    existsSync("/vercel")
    || existsSync("/vercel/path")
    || existsSync("/vercel/path0")
    || existsSync("/vercel/output")
  );
}

async function detect(context: DeployDetectionContext): Promise<boolean> {
  if (isRunningInsideVercelContainer(context.appRoot)) {
    return true;
  }

  if (context.env.NOW_BUILDER || context.env.VERCEL || context.env.VERCEL_ENV) {
    return true;
  }
  return false;
}

async function materializeLinkedFunctions(functionsDir: string): Promise<void> {
  const entries = await readdir(functionsDir, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    if (!entry.name.endsWith(".func")) {
      continue;
    }

    const functionPath = path.join(functionsDir, entry.name);
    const stats = await lstat(functionPath).catch(() => null);
    if (!stats?.isSymbolicLink()) {
      continue;
    }

    const resolvedTarget = await realpath(functionPath).catch(() => null);
    if (!resolvedTarget) {
      continue;
    }

    await rm(functionPath, { recursive: true, force: true });
    await cp(resolvedTarget, functionPath, {
      recursive: true,
      force: true,
    });
  }
}

async function listFunctionDirectories(functionsDir: string): Promise<string[]> {
  const entries = await readdir(functionsDir, { withFileTypes: true }).catch(() => []);
  const functionNames: string[] = [];

  for (const entry of entries) {
    if (!entry.name.endsWith(".func")) {
      continue;
    }

    const functionPath = path.join(functionsDir, entry.name);
    if (entry.isDirectory()) {
      functionNames.push(entry.name);
      continue;
    }

    if (!entry.isSymbolicLink()) {
      continue;
    }

    const linkedStats = await stat(functionPath).catch(() => null);
    if (linkedStats?.isDirectory()) {
      functionNames.push(entry.name);
    }
  }

  return functionNames;
}

/**
 * Removes catch-all functions no route can reach, and the routes that pointed at them.
 *
 * A Vercel route table is evaluated in order, so two catch-all routes are legal but only the first can ever match.
 * Nitro emits one catch-all for its handler and one for its fallback function, and Resux used to ship both: a
 * scaffolded app's deployment carried two identical copies of the whole server (73 MB each, measured on 1.15.0) where
 * only the first was ever invoked. Nothing about serving changes - the routes removed here could not match - and the
 * upload is one server smaller.
 */
async function pruneUnreachableCatchAllFunctions(
  functionsDir: string,
  functionNames: string[],
  routes: BuildOutputRoute[],
): Promise<{ functionNames: string[]; routes: BuildOutputRoute[] }> {
  const catchAllRoutes = routes.filter(
    (route): route is BuildOutputRoute & { dest: string } =>
      isRecord(route) && isCatchAllRouteSrc(route.src) && typeof route.dest === "string",
  );
  if (catchAllRoutes.length < 2) {
    return { functionNames, routes };
  }

  const reachable = catchAllRoutes[0];
  // The first catch-all is reachable only if its function is on disk. A partly-broken output can list the route and be
  // missing the directory it names; pruning the others then deletes the only function that exists and leaves the route
  // pointing at nothing, so a partly-broken output becomes an empty one. Leave both lists alone and let the missing
  // function fail the way it already would.
  const reachableFunctionName = reachable.dest.startsWith("/") ? reachable.dest.slice(1) : reachable.dest;
  if (!functionNames.includes(`${reachableFunctionName}.func`)) {
    return { functionNames, routes };
  }
  const unreachable = new Set(catchAllRoutes.slice(1));
  const keptRoutes = routes.filter((route) => !unreachable.has(route as typeof reachable));
  const stillReferenced = new Set(
    keptRoutes
      .map((route) => (isRecord(route) && typeof route.dest === "string" ? route.dest : null))
      .filter((dest): dest is string => dest !== null)
      .map((dest) => (dest.startsWith("/") ? dest.slice(1) : dest)),
  );

  const keptFunctionNames = [...functionNames];
  for (const route of unreachable) {
    const functionName = route.dest.startsWith("/") ? route.dest.slice(1) : route.dest;
    // Only a function whose every route was unreachable is removed: one that another route still reaches stays.
    if (stillReferenced.has(functionName)) {
      continue;
    }
    const directoryName = `${functionName}.func`;
    const index = keptFunctionNames.indexOf(directoryName);
    if (index === -1) {
      continue;
    }
    await rm(path.join(functionsDir, directoryName), { recursive: true, force: true });
    keptFunctionNames.splice(index, 1);
  }

  return { functionNames: keptFunctionNames, routes: keptRoutes };
}

async function postBuild(context: DeployBuildContext): Promise<void> {
  await ensureResuxClientAssets(context.appRoot, [
    {
      root: path.join(context.appRoot, ".output"),
      target: path.join(context.appRoot, ".output", "public", "__resux"),
    },
    {
      root: path.join(context.appRoot, ".vercel", "output"),
      target: path.join(context.appRoot, ".vercel", "output", "static", "__resux"),
    },
  ], context.outDir);
  await assertRuntimeClientAsset(path.join(context.appRoot, ".vercel", "output", "static"));

  const appAssetsDir = path.join(context.appRoot, "assets");
  const vercelStaticAssetsDir = path.join(context.appRoot, ".vercel", "output", "static", "assets");
  if (await pathExists(appAssetsDir)) {
    await mkdir(path.dirname(vercelStaticAssetsDir), { recursive: true });
    await cp(appAssetsDir, vercelStaticAssetsDir, {
      recursive: true,
      force: true,
    });
  }

  const outputDir = path.join(context.appRoot, ".vercel", "output");
  const functionsDir = path.join(outputDir, "functions");
  await materializeLinkedFunctions(functionsDir);

  const listedFunctionNames = await listFunctionDirectories(functionsDir);
  if (!listedFunctionNames.length) {
    throw new Error(
      "Resux vercel deployment output is missing function directories under .vercel/output/functions.",
    );
  }

  // The route table decides which functions a deployment can reach, and it is read before anything is copied into a
  // function: a function no route reaches is deleted here rather than filled first and deleted after.
  const outputConfigPath = path.join(outputDir, "config.json");
  const parsedOutputConfig = await readJsonRecord(outputConfigPath);
  const safeOutputConfig = normalizeBuildOutputConfig(parsedOutputConfig ?? {});
  const initialRoutes = Array.isArray(safeOutputConfig.routes)
    ? (safeOutputConfig.routes as BuildOutputRoute[]).map(normalizeRoute)
    : [];
  const pruned = await pruneUnreachableCatchAllFunctions(
    functionsDir,
    listedFunctionNames,
    initialRoutes,
  );
  const functionNames = pruned.functionNames;
  const routes = pruned.routes;

  const functionRoots = functionNames.map((functionName) =>
    path.join(functionsDir, functionName)
  );
  await ensureResuxServerPayload(
    context.appRoot,
    functionRoots.map((root) => path.join(root, ".resux", "server")),
    context.outDir,
  );
  await ensureResuxServerBundle(
    context.appRoot,
    functionRoots.map((root) => path.join(root, ".resux", "server-bundle")),
    context.outDir,
  );
  await ensureResuxClientAssets(
    context.appRoot,
    functionRoots.map((root) => ({
      root,
      target: path.join(root, ".resux", "client"),
    })),
    context.outDir,
  );
  await ensureResuxProductionReport(context.appRoot, functionRoots, context.outDir);
  await ensureResuxFrameworkRuntime(context.appRoot, functionRoots);
  await ensureServerRuntimeDependencyTrees(
    context.appRoot,
    path.join(context.outDir, "server"),
    functionRoots,
    "Resux Vercel",
  );
  await ensureRuntimeDependencyTrees(
    context.appRoot,
    functionRoots,
    "sharp",
    "Resux Vercel image optimizer",
  );
  for (const functionRoot of functionRoots) {
    const manifestPath = path.join(functionRoot, ".resux", "server", "manifest.mjs");
    if (!(await pathExists(manifestPath))) {
      const chunkManifestPath = path.join(functionRoot, "chunks", "raw", "manifest.mjs");
      const hasChunkManifest = await pathExists(chunkManifestPath);
      throw new Error(
        hasChunkManifest
          ? `Resux vercel deployment output is missing ${manifestPath}. Found ${chunkManifestPath} but not the copied Resux server payload. Stop concurrent dev/watch processes, clean .vercel/output, and rerun build.`
          : `Resux vercel deployment output is missing ${manifestPath}.`,
      );
    }
  }

  const defaultFunctionConfig = {
    runtime: resolveVercelNodeRuntime(),
    handler: "index.mjs",
    launcherType: "Nodejs",
    shouldAddHelpers: false,
    supportsResponseStreaming: true,
  };

  for (const functionRoot of functionRoots) {
    const functionConfigPath = path.join(functionRoot, ".vc-config.json");
    if (!(await pathExists(functionConfigPath))) {
      await writeFile(
        functionConfigPath,
        JSON.stringify(defaultFunctionConfig, null, 2),
        "utf8",
      );
    }
  }

  const hasFilesystemRoute = routes.some((route) => route?.handle === "filesystem");
  if (!hasFilesystemRoute) {
    routes.push({ handle: "filesystem" });
  }

  const fallbackFunctionName = resolveFallbackFunctionName(functionNames);
  const hasNativeCatchAllFunction = functionNames.includes("[...].func");
  const hasCatchAllRoute =
    hasNativeCatchAllFunction || routes.some((route) => isCatchAllRouteSrc(route?.src));
  const hasFallbackDest = fallbackFunctionName
    ? routes.some((route) => routeDestIncludesFunctionName(route ?? {}, fallbackFunctionName))
    : false;
  if (fallbackFunctionName && !hasCatchAllRoute && !hasFallbackDest) {
    routes.push({ src: "/(.*)", dest: `/${fallbackFunctionName}` });
  }

  const outputConfig: BuildOutputConfig = {
    ...safeOutputConfig,
    version: 3,
    routes,
  };
  await mkdir(path.dirname(outputConfigPath), { recursive: true });

  // Last, after every copy: a function carries what its runtime entry reaches, not what the tree it was copied from
  // imports. The app's own server imports are kept by name because they live in the compile output, not the function.
  const appDependencies = await collectServerRuntimeDependencyNames(path.join(context.outDir, "server"));
  for (const functionName of await listFunctionDirectories(functionsDir)) {
    const functionRoot = path.join(functionsDir, functionName);
    await pruneUnreachableRuntimeDependencies({
      appRoot: context.appRoot,
      serverRoot: functionRoot,
      keep: [...appDependencies, "sharp"],
      entryFiles: [
        path.join(functionRoot, "index.mjs"),
        path.join(functionRoot, "node_modules", "resuxjs", "dist", "node.js"),
        path.join(functionRoot, "node_modules", "resuxjs", "dist", "runtime", "index.js"),
      ],
    });
  }

  await writeJson(outputConfigPath, outputConfig);
}

export const vercelDeployModule: DeployTargetModule = {
  target: "vercel",
  presetAliases: ["vercel", "vercel-edge"],
  outputLabel: ".vercel/output",
  detect,
  inferPreset: () => "vercel",
  postBuild,
};
