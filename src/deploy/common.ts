import { recordBuildPolicyProvenance } from "../halal-core/config.js";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { describeInstalledPath } from "../installed-package.js";
import { assertOneOf } from "../core/config.js";
import { pathToFileURL } from "node:url";
import { RESUX_DEPLOY_TARGETS, type ResuxDeployConfig, type ResuxDeployTarget } from "./types.js";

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
  if (value === undefined || value === null) {
    return null;
  }

  // A string outside the set used to return null here, and every caller read null as "the project named no target":
  // `deploy.target: "vercel2"` was dropped, auto-detection picked the provider from the environment, and the build went
  // somewhere the project had not chosen. Case and surrounding space are still accepted; a value the deploy cannot act
  // on stops it, naming the field, the value and the six targets.
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : value;
  assertOneOf(normalized, RESUX_DEPLOY_TARGETS, "deploy.target");
  return normalized as ResuxDeployTarget;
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

interface MaskedConfigSource {
  /** The source with every comment replaced by spaces. String contents are intact, so option values can be read. */
  withoutComments: string;
  /** The same text with string contents blanked as well, so a brace or a key inside a value is not structure. */
  code: string;
}

/**
 * Returns the config source twice: once with comments blanked, once with comments and string contents blanked.
 *
 * Both are the same length as the source and keep every character where it was, so a position found in one is the
 * same position in the other. That is what lets a `//` inside `"https://..."` stay part of a value instead of starting
 * a comment, and a commented-out `target: "auto"` stay out of the answer that decides whether a build is a deployment.
 *
 * A `/` opens a comment only when `//` or `/*` follows it, so division and regex literals are left alone. A regex
 * literal is not tracked to its end, which is why this is pointed at the deploy block rather than used as a parser:
 * a regex whose body holds a brace would still be miscounted, and a real parser is the answer if that ever matters.
 */
function maskConfigSource(source: string): MaskedConfigSource {
  const blank = (text: string): string => text.replace(/[^\n]/g, " ");
  let withoutComments = "";
  let code = "";
  let index = 0;

  while (index < source.length) {
    const char = source[index]!;
    const next = source[index + 1];

    if (char === "/" && next === "/") {
      const lineBreak = source.indexOf("\n", index);
      const end = lineBreak === -1 ? source.length : lineBreak;
      const masked = blank(source.slice(index, end));
      withoutComments += masked;
      code += masked;
      index = end;
      continue;
    }

    if (char === "/" && next === "*") {
      const close = source.indexOf("*/", index + 2);
      const end = close === -1 ? source.length : close + 2;
      const masked = blank(source.slice(index, end));
      withoutComments += masked;
      code += masked;
      index = end;
      continue;
    }

    if (char === '"' || char === "'" || char === "`") {
      let end = index + 1;
      while (end < source.length) {
        if (source[end] === "\\") {
          end += 2;
          continue;
        }
        if (source[end] === char) {
          end += 1;
          break;
        }
        end += 1;
      }
      const terminated = end <= source.length && end - 1 > index && source[end - 1] === char;
      const interiorEnd = terminated ? end - 1 : Math.min(end, source.length);
      withoutComments += source.slice(index, end);
      code += char + blank(source.slice(index + 1, interiorEnd)) + (terminated ? char : "");
      index = end;
      continue;
    }

    withoutComments += char;
    code += char;
    index += 1;
  }

  return { withoutComments, code };
}

// Returns the text inside the `deploy: { ... }` braces so option lookups cannot
// leak into unrelated blocks that also define `target` or `preset` keys.
//
// Comments are blanked before the braces are counted and before the options are read. A commented-out
// `target: "auto"` left above a live `target: "vercel"` answered first, so the build was judged a non-deployment and
// the Halal guard did not ask for the signing secret a production artifact needs - the failure the source reader
// exists to prevent, reopened by a comment. A `}` inside a comment ended the block early, and a brace inside a value
// counted as structure, so string contents are blanked for the count as well.
function extractDeployBlock(source: string): string | null {
  const masked = maskConfigSource(source);
  const open = masked.code.match(/\bdeploy\s*:\s*\{/);
  if (!open || open.index === undefined) {
    return null;
  }

  const start = open.index + open[0].length;
  let depth = 1;
  for (let index = start; index < masked.code.length; index += 1) {
    const char = masked.code[index];
    if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return masked.withoutComments.slice(start, index);
      }
    }
  }

  return masked.withoutComments.slice(start);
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
  /** Where the preset came from specifically: a preset the source does not write is the previous build's answer. */
  presetFrom: "source" | "compiled" | "none";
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
    // The source wins on what it names; anything it does not name keeps the compiled value - except the preset. A
    // preset is the previous build's answer for its own target, so a source that names a target is choosing the target
    // now and must not inherit the old build's preset: a project switched back to "auto" kept deploying to the provider
    // its last build used, and `resux check` armed the signing-secret guard for a target the config no longer named.
    if (source.config.target !== undefined) {
      delete fromCompiled.nitroPreset;
    }
    const presetFrom = source.config.nitroPreset !== undefined
      ? "source"
      : (fromCompiled.nitroPreset !== undefined ? "compiled" : "none");
    return { config: { ...fromCompiled, ...source.config }, from: "source", presetFrom };
  }
  if (source.kind === "silent") {
    // The project configures no deploy block at all. The previous build does not get to give it one.
    return { config: {}, from: "none", presetFrom: "none" };
  }
  const fromCompiled = await readDeployConfigFromCompiled(outDir);
  const hasCompiled = Boolean(fromCompiled.target || fromCompiled.nitroPreset);
  return {
    config: fromCompiled,
    from: hasCompiled ? "compiled" : "none",
    presetFrom: fromCompiled.nitroPreset !== undefined ? "compiled" : "none"
  };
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
    // The alternation that used to be here was the same closed list as normalizeDeployTarget, so an unknown target
    // matched nothing and was dropped without a word. Any quoted value is read now and the target check decides.
    const targetMatch = deployBlock.match(/\btarget\s*:\s*["']([^"']*)["']/i);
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
  return describeInstalledPath(appRoot, target);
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

  // The build manifest is written beside the server, not inside it, so copying `server` alone shipped an artifact whose
  // `.resux` directory had no `manifest.json`. The runtime stopped needing it when the health endpoint began reading the
  // manifest the way the page handler does, but `resux preview` on that artifact still finds no manifest, rebuilds, and
  // says so - a deploy artifact that cannot be served as it was built. Each function root gets the file beside its
  // `server` directory, which is where the build directory would have put it.
  // A deployment identifies its own policy by the provenance the build records beside the compiled config. The build
  // directory's own copy is written before this deploy step runs, and the function-preset artifacts were shipped without
  // one, so a function directory - which is shaped like a build output - was refused at start for a policy it carried.
  // The copy is this build's bytes, so the record is written for the copy: same config, hashed as it now sits.
  for (const target of targets) {
    if (await pathExists(path.join(target, "config.mjs"))) {
      recordBuildPolicyProvenance(appRoot, target);
    }
  }

  const manifestSource = path.join(buildOutputDir(appRoot, outDir), "manifest.json");
  if (!(await pathExists(manifestSource))) {
    return;
  }
  for (const target of targets) {
    await cp(manifestSource, path.join(path.dirname(target), "manifest.json"), { force: true });
  }
}

/**
 * The compiled SSR bundle (outDir/server-bundle/index.mjs). It is what carries a Vue island's renderer into a server:
 * the manifest names the island's .vue source and only a bundler can compile that, so the plain manifest keeps a dynamic
 * import of a module the bundler never saw. Shipping the bundle is what makes the island renderable on a bundled-server
 * target the way it already is on the node target, which imports this same file.
 */
/**
 * How many Vue islands the built server manifest declares, and whether it declares a server renderer for any of them.
 *
 * The manifest is the only record a deploy step has of what the build intended: `vueIslands` lists every island the
 * build found, and `vueIslandRenderers` is written only when the island server build produced renderers. Islands with
 * no renderer are served as an empty container with no server markup, and nothing fails, which is how a deployment can
 * answer 200 on every route and render nothing.
 */
function readIslandCoverage(manifest: string): { islands: number | null; hasRenderers: boolean; clientOnly: boolean } {
  return {
    islands: readIslandCount(manifest),
    hasRenderers: /export const vueIslandRenderers\s*=/.test(manifest),
    // The app's config asked the build to continue when its islands could not be compiled for the server, and the build
    // recorded that here, so a deploy step can tell a deliberate browser-only artifact from one whose island build
    // failed. It is not a claim that the islands cannot be server rendered: a build whose island server build succeeded
    // writes renderers as well, and then this marker means nothing.
    clientOnly: /export const islandsServer = "client-only";/.test(manifest),
  };
}

/**
 * How many islands the manifest declares, or null when it declares an island list this cannot read.
 *
 * The number the build writes is the answer, because it cannot drift from the list beside it: counting that list by
 * reading it means a change to how the list is written can turn a real artifact into a quiet zero, and a zero here is
 * what lets an artifact that renders no island through. An artifact built before that export existed falls back to
 * reading the list, and a list that is not empty but parses to no entries answers null - the shape changed under the
 * reader, and a reader that says "no islands" about a list it could not parse is the failure this guard is for.
 */
function readIslandCount(manifest: string): number | null {
  const declared = /export const vueIslandCount = (\d+);/.exec(manifest);
  if (declared) {
    return Number(declared[1]);
  }
  const block = /export const vueIslands = \{([\s\S]*?)\n\};/.exec(manifest);
  if (!block) {
    // No island list at all: an artifact from before the manifest carried one, which is the one case this has to let
    // through unmeasured.
    return /export const vueIslands\b/.test(manifest) ? null : 0;
  }
  const body = block[1].trim();
  if (body.length === 0) {
    return 0;
  }
  // An entry is a key and a colon: quoted, or a bare identifier a generator may emit. Anything else in the list is a
  // comment or a shape this reader does not know, and either way the count is not proven.
  const entries = body.match(/^\s*(?:"[^"\n]*"|'[^'\n]*'|[A-Za-z_$][\w$]*)\s*:/gm) ?? [];
  return entries.length > 0 ? entries.length : null;
}

export async function ensureResuxServerBundle(
  appRoot: string,
  targets: string[],
  outDir?: string,
): Promise<void> {
  if (!targets.length) {
    return;
  }

  const buildRoot = buildOutputDir(appRoot, outDir);
  const source = path.join(buildRoot, "server-bundle");
  const manifestPath = path.join(buildRoot, "server", "manifest.mjs");
  const manifest = await readFile(manifestPath, "utf8").catch(() => "");
  const { islands: declaredIslands, hasRenderers, clientOnly } = readIslandCoverage(manifest);
  if (declaredIslands === null) {
    throw new Error(
      `Resux deployment cannot read the Vue island list from ${manifestPath}: the manifest declares islands in a shape this version does not recognise, `
        + "so the check that refuses an artifact which would render no island cannot run. Nothing was deployed. "
        + "Rebuild with this framework version and deploy that build output.",
    );
  }
  const islands = declaredIslands;

  // A deployment target ships what it renders. Two ways to ship nothing, and both are errors here rather than an
  // artifact that answers 200 with an empty container: the build produced no island renderer at all, or it produced
  // renderers and the bundle that carries them is not in the build output.
  if (islands > 0 && !hasRenderers && clientOnly) {
    // Deliberate, and recorded by the build: the app asked the build to continue without island server rendering, so
    // there is no renderer to ship and nothing was lost. Say it once so a deploy log shows the trade rather than hiding
    // it.
    console.warn(
      `[resux] Warning: deploying ${islands} island(s) with no server renderer: the build continued because islands.server is "client-only". Every island is served from the browser and no island markup is rendered on the server.`,
    );
  }
  if (islands > 0 && !hasRenderers && !clientOnly) {
    throw new Error(
      `Resux deployment is missing the Vue island renderer: the build found ${islands} island(s) and compiled a server renderer for none of them, so every island would be served as an empty container. ` +
        "This happens when the island server build fails (the build log carries the reason) or when the compiler runs with `BuildOptions.server: \"modules\"`, an argument to `buildProject` rather than a `resux.config` key, which writes no server bundle at all. " +
        "Fix the island build, then rebuild; do not deploy this artifact.",
    );
  }
  if (!(await pathExists(source))) {
    if (islands > 0) {
      throw new Error(
        clientOnly
          ? `Resux deployment is missing ${source}: the app asked the build to continue without island server rendering, and the bundle that serves its routes is not in the build output. ` +
            "Rebuild with `resux build` and check that the build is not skipping the server bundle."
          : `Resux deployment is missing ${source}: the build compiled a server renderer for its Vue islands and the bundle that carries them is not in the build output, so every island would be served as an empty container. ` +
            "Rebuild with `resux build` and check that the build is not skipping the server bundle.",
      );
    }
    return;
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
