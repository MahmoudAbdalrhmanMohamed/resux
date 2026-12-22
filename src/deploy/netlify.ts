import { readdir } from "node:fs/promises";
import path from "node:path";
import {
  assertRuntimeClientAsset,
  ensureResuxClientAssets,
  ensureResuxServerBundle,
  ensureResuxServerPayload,
  pathExists,
} from "./common.js";
import { ensureResuxFrameworkRuntime } from "./framework-runtime.js";
import { ensureResuxProductionReport } from "./production-report.js";
import {
  collectServerRuntimeDependencyNames,
  pruneUnreachableRuntimeDependencies,
  ensureRuntimeDependencyTrees,
  ensureServerRuntimeDependencyTrees,
} from "./runtime-dependencies.js";
import type {
  DeployBuildContext,
  DeployDetectionContext,
  DeployTargetModule,
} from "./types.js";

async function detect(context: DeployDetectionContext): Promise<boolean> {
  if (context.env.NETLIFY && !context.env.NETLIFY_LOCAL) {
    return true;
  }

  return pathExists(path.join(context.appRoot, "netlify.toml"));
}

async function listInternalFunctionRoots(appRoot: string): Promise<string[]> {
  const functionsInternalDir = path.join(appRoot, ".netlify", "functions-internal");
  const entries = await readdir(functionsInternalDir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(functionsInternalDir, entry.name));
}

async function postBuild(context: DeployBuildContext): Promise<void> {
  await ensureResuxClientAssets(context.appRoot, [
    {
      root: path.join(context.appRoot, "dist"),
      target: path.join(context.appRoot, "dist", "__resux"),
    },
    {
      root: path.join(context.appRoot, ".output"),
      target: path.join(context.appRoot, ".output", "public", "__resux"),
    },
  ], context.outDir);

  const functionRoots = await listInternalFunctionRoots(context.appRoot);
  if (!functionRoots.length) {
    throw new Error(
      "Resux netlify deployment output is missing .netlify/functions-internal server functions.",
    );
  }
  const payloadTargets = functionRoots.map((functionRoot) =>
    path.join(functionRoot, ".resux", "server")
  );
  await ensureResuxServerPayload(context.appRoot, payloadTargets, context.outDir);
  await ensureResuxServerBundle(
    context.appRoot,
    functionRoots.map((functionRoot) => path.join(functionRoot, ".resux", "server-bundle")),
    context.outDir,
  );
  await ensureResuxProductionReport(context.appRoot, functionRoots, context.outDir);
  await ensureResuxFrameworkRuntime(context.appRoot, functionRoots);
  // The same rule as the node and vercel targets: a function carries what its runtime entry reaches. Without this the
  // Netlify target would keep shipping the build toolchain after the others stopped.
  await ensureRuntimeDependencyTrees(
    context.appRoot,
    functionRoots,
    "sharp",
    "Resux Netlify image optimizer",
  );

  await ensureServerRuntimeDependencyTrees(
    context.appRoot,
    path.join(context.outDir, "server"),
    functionRoots,
    "Resux Netlify",
  );

  // The same rule as the node and vercel targets, last so every copy is in place first.
  const appDependencies = await collectServerRuntimeDependencyNames(path.join(context.outDir, "server"));
  for (const functionRoot of functionRoots) {
    await pruneUnreachableRuntimeDependencies({
      appRoot: context.appRoot,
      serverRoot: functionRoot,
      keep: [...appDependencies, "sharp"],
      entryFiles: [
        path.join(functionRoot, ".resux", "server", "node_modules", "resuxjs", "dist", "node.js"),
        path.join(functionRoot, ".resux", "server", "node_modules", "resuxjs", "dist", "runtime", "index.js"),
      ],
    });
  }
  await assertRuntimeClientAsset(path.join(context.appRoot, "dist"));
}

export const netlifyDeployModule: DeployTargetModule = {
  target: "netlify",
  presetAliases: ["netlify", "netlify_builder", "netlify-builder", "netlify-edge"],
  outputLabel: "dist + .netlify/functions-internal",
  detect,
  inferPreset: () => "netlify",
  postBuild,
};
