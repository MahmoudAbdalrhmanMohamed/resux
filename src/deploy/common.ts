import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ResuxDeployConfig, ResuxDeployTarget } from "./types.js";

interface AssetCopyTarget {
  root: string;
  target: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export async function pathExists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

export async function readJsonRecord(file: string): Promise<Record<string, unknown> | null> {
  const raw = await readFile(file, "utf8").catch(() => null);
  if (raw === null) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(value, null, 2), "utf8");
}

export function normalizeDeployTarget(value: unknown): ResuxDeployTarget | null {
  if (typeof value !== "string") {
    return null;
  }

  const normalized = value.trim().toLowerCase();
  if (
    normalized === "auto"
    || normalized === "node"
    || normalized === "vercel"
    || normalized === "netlify"
    || normalized === "cloudflare"
    || normalized === "static"
  ) {
    return normalized;
  }

  return null;
}

function parseDeployConfig(value: unknown): ResuxDeployConfig {
  if (!isRecord(value)) {
    return {};
  }

  // Compiled Resux config modules export the full framework config, where the
  // deployment options live under `deploy`. Keep accepting the direct shape as
  // well for compatibility with callers that already pass the deploy section.
  const deploy = isRecord(value.deploy) ? value.deploy : value;
  const target = normalizeDeployTarget(deploy.target);
  const nitroPresetCandidate = typeof deploy.nitroPreset === "string"
    ? deploy.nitroPreset.trim()
    : typeof deploy.preset === "string"
      ? deploy.preset.trim()
      : "";

  return {
    ...(target ? { target } : {}),
    ...(nitroPresetCandidate ? { nitroPreset: nitroPresetCandidate } : {}),
  };
}

// Returns the text inside the `deploy: { ... }` braces so option lookups cannot
// leak into unrelated blocks that also define `target` or `preset` keys.
function extractDeployBlock(source: string): string | null {
  const open = source.match(/\bdeploy\s*:\s*\{/);
  if (!open || open.index === undefined) {
    return null;
  }

  const start = open.index + open[0].length;
  let depth = 1;
  for (let index = start; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return source.slice(start, index);
      }
    }
  }

  return source.slice(start);
}

/**
 * The deploy config the project is asking for now.
 *
 * The compiled copy in `outDir` belongs to the previous build: `resux build` compiles `resux.config.*` into
 * `<outDir>/server/config.mjs` partway through the build, after the Halal guard has already decided whether this
 * build is a deployment. Reading the compiled copy first therefore judged a build by the config of the build before
 * it, and a project that switched `deploy.target` to a provider kept passing the guard without a signing secret for
 * one build - long enough to ship a production artifact whose report nobody can prove was not edited.
 *
 * The source is read first and decides. The compiled copy is still used for the two things the source reader cannot
 * answer: a target computed at runtime rather than written as a literal, and an output directory whose source config
 * is not there at all.
 */
export type DeployConfigSource = "source" | "compiled" | "none";

export interface ResuxDeployConfigResolution {
  config: ResuxDeployConfig;
  /** Where the values came from, so a diagnostic can name the real source instead of guessing. */
  from: DeployConfigSource;
}

/**
 * The deploy config for the build being made, and where it came from.
 *
 * The compiled copy under the output directory belongs to the previous build, so it answers only what the source
 * cannot: a target written as an expression rather than a literal. A project whose config has no `deploy` block is
 * saying it has no target, and that is a different statement from "I could not read the value" - measured before this
 * rule, a project built once as static and then changed to configure nothing kept building as static, and the
 * diagnostic named resux.config for a value the config did not contain.
 */
export async function resolveResuxDeployConfig(
  appRoot: string,
  outDir: string,
): Promise<ResuxDeployConfigResolution> {
  const source = await readDeployConfigFromSource(appRoot);
  if (source.kind === "names") {
    const fromCompiled = await readDeployConfigFromCompiled(outDir);
    // The source wins on what it names; anything it does not name keeps the compiled value.
    return { config: { ...fromCompiled, ...source.config }, from: "source" };
  }
  if (source.kind === "silent") {
    // The project configures no deploy block at all. The previous build does not get to give it one.
    return { config: {}, from: "none" };
  }
  const fromCompiled = await readDeployConfigFromCompiled(outDir);
  const hasCompiled = Boolean(fromCompiled.target || fromCompiled.nitroPreset);
  return { config: fromCompiled, from: hasCompiled ? "compiled" : "none" };
}

export async function loadResuxDeployConfig(
  appRoot: string,
  outDir: string,
): Promise<ResuxDeployConfig> {
  return (await resolveResuxDeployConfig(appRoot, outDir)).config;
}

async function readDeployConfigFromCompiled(outDir: string): Promise<ResuxDeployConfig> {
  const compiledConfigFile = path.join(outDir, "server", "config.mjs");
  if (!(await pathExists(compiledConfigFile))) {
    return {};
  }
  const configModule = await import(
    `${pathToFileURL(compiledConfigFile).href}?t=${Date.now()}`
  ).catch(() => null);
  return parseDeployConfig((configModule as { default?: unknown } | null)?.default);
}

interface SourceDeployConfig {
  /**
   * names: a literal target or preset was read. unreadable: a deploy block exists but its values are expressions.
   * silent: a config file exists and has no deploy block, so the project configures no target. absent: no config file.
   */
  kind: "names" | "unreadable" | "silent" | "absent";
  config: ResuxDeployConfig;
}

async function readDeployConfigFromSource(appRoot: string): Promise<SourceDeployConfig> {
  const sourceConfigFiles = [
    path.join(appRoot, "resux.config.ts"),
    path.join(appRoot, "resux.config.mjs"),
    path.join(appRoot, "resux.config.js"),
  ];
  let sawConfigFile = false;
  let sawDeployBlock = false;
  for (const configFile of sourceConfigFiles) {
    if (!(await pathExists(configFile))) {
      continue;
    }
    sawConfigFile = true;

    const source = await readFile(configFile, "utf8").catch(() => "");
    const deployBlock = extractDeployBlock(source);
    if (deployBlock === null) {
      continue;
    }
    sawDeployBlock = true;
    const targetMatch = deployBlock.match(
      /\btarget\s*:\s*["'](auto|node|vercel|netlify|cloudflare|static)["']/i,
    );
    const presetMatch = deployBlock.match(
      /\b(?:nitroPreset|preset)\s*:\s*["']([^"']+)["']/i,
    );
    if (!targetMatch && !presetMatch) {
      continue;
    }

    const target = normalizeDeployTarget(targetMatch?.[1]);
    const nitroPreset = presetMatch?.[1]?.trim();
    return {
      kind: "names",
      config: {
        ...(target ? { target } : {}),
        ...(nitroPreset ? { nitroPreset } : {}),
      },
    };
  }

  if (!sawConfigFile) {
    return { kind: "absent", config: {} };
  }
  return { kind: sawDeployBlock ? "unreadable" : "silent", config: {} };
}

export function normalizeProviderPreset(provider: string): string {
  switch (provider) {
    case "aws_amplify":
      return "aws-amplify";
    case "azure_static":
      return "azure";
    case "cloudflare_pages":
      return "cloudflare-pages";
    case "netlify":
      return "netlify";
    case "render":
      return "render-com";
    case "stormkit":
      return "stormkit";
    case "vercel":
      return "vercel";
    case "cleavr":
      return "cleavr";
    case "zeabur":
      return "zeabur";
    default:
      return provider;
  }
}

export function detectDeployProviderFromEnv(env: NodeJS.ProcessEnv): string | null {
  if (env.NOW_BUILDER || env.VERCEL || env.VERCEL_ENV) {
    return "vercel";
  }
  if (env.NETLIFY && !env.NETLIFY_LOCAL) {
    return "netlify";
  }
  if (env.CF_PAGES || env.CLOUDFLARE_PAGES) {
    return "cloudflare_pages";
  }
  if (env.INPUT_AZURE_STATIC_WEB_APPS_API_TOKEN || env.AZURE_STATIC) {
    return "azure_static";
  }
  if (env.AWS_AMPLIFY || env.AWS_APP_ID) {
    return "aws_amplify";
  }
  if (env.STORMKIT) {
    return "stormkit";
  }
  if (env.RENDER) {
    return "render";
  }
  if (env.CLEAVR) {
    return "cleavr";
  }
  if (env.ZEABUR) {
    return "zeabur";
  }
  return null;
}

/** The directory the build wrote to: the configured buildDir when the caller knows it, ".resux" otherwise. */
export function buildOutputDir(appRoot: string, outDir?: string): string {
  return outDir ?? path.join(appRoot, ".resux");
}

/**
 * A project-relative path with forward slashes, so a message reads the same on every platform. Windows writes these
 * with backslashes, and a user comparing the message with the docs or with a build log should not see a different
 * separator for the same directory.
 */
export function projectRelativePath(appRoot: string, target: string): string {
  return path.relative(appRoot, target).split(path.sep).join("/") || target;
}

/** Names the directory that was searched, so a project with a custom buildDir is not told about ".resux". */
export function missingBuildOutputMessage(appRoot: string, searched: string, part: string): string {
  return `Resux deployment is missing the build's ${part} output (looked in ${projectRelativePath(appRoot, searched)}). `
    + "Run `resux build` and retry; if you set buildDir, build with the same setting.";
}

export async function ensureResuxClientAssets(
  appRoot: string,
  targets: AssetCopyTarget[],
  outDir?: string,
): Promise<void> {
  if (!targets.length) {
    return;
  }

  const source = path.join(buildOutputDir(appRoot, outDir), "client");
  if (!(await pathExists(source))) {
    throw new Error(missingBuildOutputMessage(appRoot, source, "client"));
  }

  for (const { root, target } of targets) {
    if (!(await pathExists(root))) {
      continue;
    }
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target, {
      recursive: true,
      force: true,
    });
  }
}

export async function ensureResuxServerPayload(
  appRoot: string,
  targets: string[],
  outDir?: string,
): Promise<void> {
  if (!targets.length) {
    return;
  }

  const source = path.join(buildOutputDir(appRoot, outDir), "server");
  if (!(await pathExists(source))) {
    throw new Error(missingBuildOutputMessage(appRoot, source, "server"));
  }

  for (const target of targets) {
    await mkdir(path.dirname(target), { recursive: true });
    await cp(source, target, {
      recursive: true,
      force: true,
    });
  }
}

export async function assertResuxServerManifest(
  appRoot: string,
  outDir?: string,
): Promise<void> {
  const buildRoot = buildOutputDir(appRoot, outDir);
  const serverRoot = path.join(buildRoot, "server");
  if (!(await pathExists(serverRoot))) {
    throw new Error(missingBuildOutputMessage(appRoot, serverRoot, "server"));
  }

  const manifestJsonPath = path.join(buildRoot, "manifest.json");
  const configPath = path.join(serverRoot, "config.mjs");
  if (!(await pathExists(manifestJsonPath)) && !(await pathExists(configPath))) {
    throw new Error(
      "Resux deployment is missing .resux/manifest.json or .resux/server/config.mjs. Run `resux build` and retry.",
    );
  }
}

export async function assertRuntimeClientAsset(
  root: string,
  relativePath = path.join("__resux", "runtime-client.mjs"),
): Promise<void> {
  const asset = path.join(root, relativePath);
  if (await pathExists(asset)) {
    return;
  }

  throw new Error(
    `Resux deployment output is missing ${relativePath.replaceAll("\\", "/")} in ${root}.`,
  );
}
