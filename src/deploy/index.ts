import {
  detectDeployProviderFromEnv,
  normalizeProviderPreset,
  resolveResuxDeployConfig,
} from "./common.js";
import { cloudflareDeployModule } from "./cloudflare.js";
import { netlifyDeployModule } from "./netlify.js";
import { nodeDeployModule } from "./node.js";
import { staticDeployModule } from "./static.js";
import type {
  DeployBuildContext,
  DeployDetectionContext,
  DeploymentResolution,
  DeployTargetModule,
  ResuxResolvedDeployTarget,
} from "./types.js";
import { vercelDeployModule } from "./vercel.js";

const deployModules: DeployTargetModule[] = [
  vercelDeployModule,
  netlifyDeployModule,
  cloudflareDeployModule,
  staticDeployModule,
  nodeDeployModule,
];

const moduleByTarget = new Map<ResuxResolvedDeployTarget, DeployTargetModule>(
  deployModules.map((module) => [module.target, module]),
);

function moduleFromPreset(preset: string): DeployTargetModule | null {
  const normalized = preset.trim().toLowerCase();
  if (!normalized) {
    return null;
  }

  return deployModules.find((module) =>
    module.presetAliases.some((alias) => alias === normalized)
  ) ?? null;
}

function buildDetectionContext(
  appRoot: string,
  outDir: string,
  env: NodeJS.ProcessEnv,
  explicitNitroPreset: string | null,
  deployConfig: DeployDetectionContext["deployConfig"],
): DeployDetectionContext {
  return {
    appRoot,
    outDir,
    env,
    explicitNitroPreset,
    deployConfig,
  };
}

function resolveModuleFromTarget(target: string | undefined): DeployTargetModule | null {
  if (!target || target === "auto") {
    return null;
  }
  return moduleByTarget.get(target as ResuxResolvedDeployTarget) ?? null;
}

function readExplicitNitroPreset(
  env: NodeJS.ProcessEnv,
  configPreset: string | undefined,
): string | null {
  const envPreset = (env.NITRO_PRESET ?? env.RESUX_NITRO_PRESET)?.trim();
  if (envPreset) {
    return envPreset;
  }
  const normalizedConfigPreset = configPreset?.trim();
  return normalizedConfigPreset || null;
}

function createResolution(
  module: DeployTargetModule,
  nitroPreset: string | null,
  reason: string,
  isProductionDeployment: boolean,
): DeploymentResolution {
  return {
    target: module.target,
    nitroPreset,
    outputLabel: module.outputLabel,
    reason,
    isProductionDeployment,
  };
}

/**
 * Whether this build runs in a real deployment environment. The question is about the environment, not about which
 * module the resolution landed on: a provider that sets VERCEL, NETLIFY, CF_PAGES, CLOUDFLARE_PAGES or WORKERS_CI
 * is deploying, and a project that set deploy.target asked for a deployment. A committed netlify.toml on its own is
 * a file in the repository, and a NITRO_PRESET for a local node-server or static build is a build choice; both stay
 * local, so configuration nobody deployed does not turn a local build into a production one.
 */
function isProductionDeployment(
  env: NodeJS.ProcessEnv,
  configuredTarget: string | undefined,
  explicitNitroPreset: string | null,
): boolean {
  const target = configuredTarget?.trim();
  if (target && target !== "auto") {
    return true;
  }
  if ((env.WORKERS_CI ?? "").trim()) {
    return true;
  }
  if (detectDeployProviderFromEnv(env) !== null) {
    return true;
  }
  // A preset that names a provider is a deployment target even when the provider set no variable of its own: CI
  // that sets only NITRO_PRESET=vercel is deploying to vercel. A preset for a local node-server or static build is
  // a build choice, so it stays local.
  const presetModule = explicitNitroPreset ? moduleFromPreset(explicitNitroPreset) : null;
  return presetModule !== null && presetModule !== nodeDeployModule && presetModule !== staticDeployModule;
}

export async function resolveDeployment(
  appRoot: string,
  outDir: string,
  env: NodeJS.ProcessEnv,
): Promise<DeploymentResolution> {
  const deployResolution = await resolveResuxDeployConfig(appRoot, outDir);
  const deployConfig = deployResolution.config;
  const explicitNitroPreset = readExplicitNitroPreset(env, deployConfig.nitroPreset);
  const productionDeployment = isProductionDeployment(env, deployConfig.target, explicitNitroPreset);
  const detectionContext = buildDetectionContext(
    appRoot,
    outDir,
    env,
    explicitNitroPreset,
    deployConfig,
  );

  if (explicitNitroPreset) {
    const presetModule = moduleFromPreset(explicitNitroPreset);
    if (presetModule) {
      // The same provenance rule as the target branch below: a preset the project did not write is the previous
      // build's, and the message says so instead of calling it explicit.
      return createResolution(
        presetModule,
        explicitNitroPreset,
        deployResolution.presetFrom === "compiled"
          ? "the previous build's compiled config deploy.nitroPreset"
          : "explicit Nitro preset",
        productionDeployment,
      );
    }
  }

  const configuredTargetModule = resolveModuleFromTarget(deployConfig.target);
  if (configuredTargetModule) {
    const configuredPreset =
      deployConfig.nitroPreset
      ?? configuredTargetModule.inferPreset?.(detectionContext)
      ?? null;
    return createResolution(
      configuredTargetModule,
      configuredPreset,
      // Name where the value really came from: a target read out of the previous build's compiled config is not
      // something resux.config says, and the diagnostic used to claim it was.
      deployResolution.from === "compiled"
        ? "the previous build's compiled config deploy.target"
        : "resux.config deploy.target",
      productionDeployment,
    );
  }

  const provider = detectDeployProviderFromEnv(env);
  if (provider) {
    const providerPreset = normalizeProviderPreset(provider);
    const providerModule = moduleFromPreset(providerPreset);
    if (providerModule) {
      if (providerModule.target === "cloudflare" && deployConfig.target !== "cloudflare") {
        // Cloudflare worker presets need an edge-compatible app handler.
        // Keep auto mode on node fallback unless the app explicitly opts in.
      } else {
      return createResolution(
        providerModule,
        providerPreset,
        `environment provider (${provider})`,
        productionDeployment,
      );
      }
    }
  }

  for (const module of deployModules) {
    if (module.target === "cloudflare" && deployConfig.target !== "cloudflare") {
      continue;
    }
    if (!(await module.detect?.(detectionContext))) {
      continue;
    }
    const inferredPreset = module.inferPreset?.(detectionContext) ?? null;
    return createResolution(module, inferredPreset, `${module.target} project detection`, productionDeployment);
  }

  const fallbackPreset = nodeDeployModule.inferPreset?.(detectionContext) ?? null;
  return createResolution(nodeDeployModule, fallbackPreset, "default node target", productionDeployment);
}

export async function applyDeploymentPostBuild(context: DeployBuildContext): Promise<void> {
  const module = moduleByTarget.get(context.target);
  await module?.postBuild?.(context);
}
