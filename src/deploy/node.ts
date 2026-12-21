import path from "node:path";
import {
  assertResuxServerManifest,
  assertRuntimeClientAsset,
  ensureResuxClientAssets,
  pathExists,
} from "./common.js";
import { pruneUnreachableRuntimeDependencies } from "./runtime-dependencies.js";
import type { DeployBuildContext, DeployTargetModule } from "./types.js";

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
  });
}

export const nodeDeployModule: DeployTargetModule = {
  target: "node",
  presetAliases: ["node-server", "node", "node_cluster", "node-cluster"],
  outputLabel: ".output",
  inferPreset: () => "node-server",
  postBuild,
};
