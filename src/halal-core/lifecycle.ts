import { enforceDevGuard, enforceBuildGuard } from "./enforce.js";
import { resolveDeployment } from "../deploy/index.js";

export function registerHalalCoreHooks(hooks: any, appRoot: string, outDir: string) {
  if (!hooks) return;

  // Hook into build:before or compile:before lifecycle
  if (typeof hooks.hook === "function") {
    hooks.hook("build:before", async () => {
      // The same rule as the CLI build path: a build for a real deployment needs a signing secret, a local one warns.
      const deployment = await resolveDeployment(appRoot, outDir, process.env);
      await enforceBuildGuard(appRoot, outDir, {
        deployTarget: deployment.target,
        deployReason: deployment.reason,
        deployTargetIsProduction: deployment.reason !== "default node target",
      });
    });
    hooks.hook("dev:before", async () => {
      await enforceDevGuard(appRoot, outDir);
    });
  }
}
