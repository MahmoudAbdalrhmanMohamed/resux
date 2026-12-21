import { robotsBypassAgents } from "./geo/crawlers.js";
import { contentTypeFromImageBytes } from "./media/imageContentType.js";
import { createDeploymentGuide, createDockerfile, createDockerignore } from "./deploy/files.js";
import { formatAiDeliveryReport, scanAiDelivery } from "./geo/delivery.js";
import { spawn, type ChildProcess } from "node:child_process";
import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  fetchResuxMediaSource,
  RESUX_IMAGE_MAX_SOURCE_BYTES,
  RESUX_VIDEO_MAX_SOURCE_BYTES,
  ResuxMediaFetchError,
} from "./security/media-fetch.js";
import {
  isPathWithinBoundary,
  isRealPathWithinBoundary,
  prepareSafeFileWriteWithinBoundary,
  resolveRequestPathWithinBoundary,
} from "./security/path-boundary.js";
import type { ViteDevServer } from "vite";
import type { BuildOptions } from "./compiler/index.js";
import { createDevHalalInlinedModuleGuard } from "./compiler/halalInlinedModuleGuard.js";
import { vueRuntimeEntry } from "./compiler/vueRuntimeEntry.js";
import type { ResuxModuleContributions } from "./core/module-container.js";
import { createResux } from "./core/resux.js";
import { isOneEditApart, normalizeResuxGeneratedPath, resolveResuxConfig } from "./core/config.js";
import { runCreateResux } from "./create.js";
import { createServerHandlerErrorResponse, resolveErrorStatusCode, resolveErrorStatusMessage } from "./server-handler-error.js";
import { upgradeLegacyNitroHandler, assertUniqueModuleHandlers, withResuxGeneratedPlugins, type NitroHandlerContribution } from "./nitro-handler-upgrade.js";
import { withResuxRouteOwnership } from "./nitro-route-ownership.js";
import {
  applyDeploymentPostBuild,
  resolveDeployment,
} from "./deploy/index.js";
import { loadResuxDeployConfig, readJsonRecord } from "./deploy/common.js";
import {
  type ClientPluginManifestRecord,
  type ClientRouteMiddlewareManifestRecord,
  renderApp,
  renderDocument,
  renderDocumentAsync,
  type ComponentDefinition,
  type VueIslandRenderer,
  type EventHandler,
  type HeadEntry,
  type PageMeta,
  type RenderResult,
  type ResuxError,
  type ResuxPlugin,
  type ResuxRouteMiddleware,
  type RouteContext,
  type RouteMiddlewareResult,
  type RuntimeConfig,
  type ServerMiddleware,
} from "./runtime/index.js";
export * from "./runtime/index.js";
import { normalizeRequestHeaders } from "./runtime/request-headers.js";
import {
  createDevSourceWatcher,
  describeDevWatchError,
  devWatchIgnored,
  devWatchTargets,
} from "./dev-watch.js";

import {
  enforceDevGuard,
  enforceBuildGuard,
  enforceBuiltOutputGuard,
  enforceBuildReportGuard,
  enforcePreviewGuard,
  enforceProductionServerGuard,
  enforceDeploymentGuard,
  loadProjectDotEnv,
  i18nMessageSourcesFromConfig,
  loadProjectPolicy,
  scanProject,
  evaluateRules,
  formatBrowserOverlayScript,
  runHalalCheck,
  runHalalReport,
  runHalalExplain,
  runHalalSubmitReview,
  runHalalVerifyReview,
  resolveScanBuildDir
} from "./halal-core/index.js";
import {
  findApplicationRootFromModule,
  ownModuleDir,
  resolveBuildDirFromShippedConfig,
} from "./halal-core/config.js";
import {
  getHalalResponseScanner,
  type HalalResponseBodyKind,
  type HalalResponseScanVerdict,
} from "./halal-core/runtime/responseScan.js";
import { formatHalalRefusal } from "./halal-core/runtime/refusal.js";
import { mirrorFoldedPolicyIntoBuiltOutput } from "./halal-core/config.js";

/**
 * Code-unit order, written out instead of left implicit. The default array sort compares strings by code unit too, so
 * this preserves every current ordering exactly; it is explicit so the intent sits in the code, and it is not
 * `localeCompare`, because that would make generated output and cache keys depend on the host's ICU data.
 */
const compareStrings = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

function getResuxVersion(): string {
  try {
    const fileUrl = typeof import.meta?.url === "string" && !import.meta.url.startsWith("file:///_")
      ? import.meta.url
      : undefined;
    if (fileUrl) {
      const req = createRequire(fileUrl);
      return (req("../package.json") as { version?: string }).version ?? "unknown";
    }
  } catch {}
  return "unknown";
}
const version = getResuxVersion();
let activeDevBuild: Promise<void> | null = null;
let devBuildDirty = false;
let devBuildRevision = 0;
let devReloadRevision = 0;
let devLastBuildSourceMtime = 0;
const devReloadClients = new Set<ServerResponse>();
let devHalalOverlayScript = "";
const RESUX_PLACEHOLDER_SVG = `<svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
  <title id="title">Resux mark</title>
  <desc id="desc">A compact Resux monogram shaped like a resumable route.</desc>
  <defs>
    <linearGradient id="panel" x1="12" y1="8" x2="88" y2="92" gradientUnits="userSpaceOnUse">
      <stop stop-color="#111827"/>
      <stop offset="1" stop-color="#020617"/>
    </linearGradient>
    <linearGradient id="route" x1="25" y1="22" x2="73" y2="75" gradientUnits="userSpaceOnUse">
      <stop stop-color="#22D3EE"/>
      <stop offset="0.58" stop-color="#7C3AED"/>
      <stop offset="1" stop-color="#10B981"/>
    </linearGradient>
    <filter id="soft" x="8" y="8" width="80" height="80" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
      <feGaussianBlur stdDeviation="4"/>
    </filter>
  </defs>
  <rect x="4" y="4" width="88" height="88" rx="22" fill="url(#panel)"/>
  <path d="M24 29C31 20 43 16 55 18C68 20 77 29 77 41C77 54 67 62 53 62H36V77" stroke="#38BDF8" stroke-opacity="0.18" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" filter="url(#soft)"/>
  <path d="M27 76V25H54C67 25 75 32 75 42C75 52 67 59 54 59H37" stroke="url(#route)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M50 59L72 76" stroke="url(#route)" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M31 35H54C60 35 64 38 64 42C64 47 60 50 54 50H31" stroke="#F8FAFC" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="27" cy="25" r="4" fill="#22D3EE"/>
  <circle cx="72" cy="76" r="4" fill="#10B981"/>
  <path d="M22 14H34" stroke="#F8FAFC" stroke-opacity="0.22" stroke-width="3" stroke-linecap="round"/>
  <path d="M62 82H74" stroke="#F8FAFC" stroke-opacity="0.22" stroke-width="3" stroke-linecap="round"/>
</svg>
`;
const REQUIRED_GITIGNORE_ENTRIES = [
  ".resux",
  ".resux-nitro",
  ".nitro",
  ".output",
  "dist",
  "node_modules",
  "public/_resux",
  ".env",
  ".env.*",
  "!.env.example",
];
const GENERATED_DTS_PLACEHOLDER = `// Generated by Resux. Do not edit manually.
// This file will be updated by \`resux dev\` or \`resux build\`.

export {};
`;

async function importRuntimeModule<T>(specifier: string): Promise<T> {
  return import(specifier) as Promise<T>;
}

async function runCompilerBuild(
  appRoot: string,
  outDir: string,
  options: BuildOptions,
) {
  const { buildProject } = await importRuntimeModule<typeof import("./compiler/index.js")>("./compiler/index.js");
  return buildProject(appRoot, outDir, options);
}

interface RenderRedirect {
  type: "redirect";
  to: string;
  statusCode: number;
}

interface RenderAbort {
  type: "abort";
  message: string;
  statusCode: number;
  middlewareSelfRedirect?: true;
}

interface RouteRule {
  headers?: Record<string, string>;
  redirect?: string | { to: string; statusCode?: number };
  statusCode?: number;
  cache?: false | string | { maxAge?: number; swr?: number };
  cors?:
    | boolean
    | {
        origin?: string;
        methods?: string[];
        headers?: string[];
        credentials?: boolean;
      };
  halalScanBody?: boolean;
}

type RenderRouteOutcome = RenderResult | RenderRedirect | RenderAbort | null;
type DeployPreset = "node" | "docker" | "nitro";

interface LoadedRouteRecord {
  id: string;
  path: string;
  file: string;
  params: string[];
  meta?: PageMeta;
  component: ComponentDefinition;
  match(pathname: string): Record<string, string> | null;
}

interface LoadedServerHandlerRecord {
  id: string;
  path: string;
  method?: string | null;
  file: string;
  params: string[];
  handler: EventHandler;
  match(pathname: string): Record<string, string> | null;
}

interface LoadedRouteMiddlewareRecord {
  id: string;
  name: string;
  file: string;
  global: boolean;
  mode: "all" | "server" | "client";
  handler: ResuxRouteMiddleware;
}

interface LoadedServerMiddlewareRecord {
  id: string;
  file: string;
  handler: ServerMiddleware;
}

interface LoadedManifest {
  app?: ComponentDefinition;
  errorComponent?: ComponentDefinition;
  components: Record<string, ComponentDefinition>;
  layouts: Record<string, ComponentDefinition>;
  modules: Record<string, string>;
  vueIslands: Record<string, string>;
  /** Server renderers of the Vue islands the build produced, by island name. Absent in a dev or unbundled build. */
  vueIslandRenderers?: Record<string, VueIslandRenderer>;
  /** Stylesheet closure of each Vue island (its own imported CSS plus every chunk it imports), linked by the head and the loader. */
  vueIslandCss?: Record<string, string[]>;
  resuxPlugins?: ResuxPlugin[];
  plugins?: ResuxPlugin[];
  clientPlugins?: ClientPluginManifestRecord[];
  middleware: LoadedRouteMiddlewareRecord[];
  clientMiddleware?: ClientRouteMiddlewareManifestRecord[];
  serverMiddleware: LoadedServerMiddlewareRecord[];
  serverHandlers: LoadedServerHandlerRecord[];
  runtimeConfig?: RuntimeConfig;
  runtimeClientSrc?: string | null;
  appHead?: HeadEntry;
  /** Snapshot entries the app declares for every page, from resux.config. */
  appSnapshot?: Array<{ key: string; path: string; target: string }>;
  routeRules?: Record<string, RouteRule>;
  routes: LoadedRouteRecord[];
  matchRoute(pathname: string): { route: LoadedRouteRecord; params: Record<string, string> } | null;
  matchServerHandler?(pathname: string, method?: string): { route: LoadedServerHandlerRecord; params: Record<string, string> } | null;
}

interface CliOptions {
  appRoot: string;
  port?: string;
  host?: string;
  open?: boolean;
  https?: boolean;
  debug?: boolean;
  traceBuild?: boolean;
  inspectTarget?: string;
  securityHeaders?: boolean;
  json: boolean;
  deployPreset: DeployPreset;
  force: boolean;
  fix: boolean;
  aiDelivery: boolean;
}

interface TailwindPipeline {
  cliFile: string;
  inputFile: string;
  outputFile: string;
  configFile?: string;
}

export interface ResuxNodeHandlerOptions {
  appRoot?: string;
  outDir?: string;
  securityHeaders?: boolean;
  hooks?: any;
  /** In-process fetch (for example Nitro's localFetch) used for relative /api requests made while rendering. */
  localFetch?: (input: string, init?: RequestInit) => Promise<Response>;
  /**
   * The directory this framework module sits in, when it is not its own. Only tests set it, to place the module inside a
   * deployment and prove the app root is resolved from the module instead of the working directory.
   */
  moduleDir?: string;
}

// `resux build` always produces production client output. A NODE_ENV of "development" (exported in a shell, CI or
// .env) would otherwise make the Vue plugin emit dev-mode islands that are about 41 KB larger and carry the build path.
export function forceProductionForBuild(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (command !== "build" || env.NODE_ENV === "production") {
    return false;
  }
  const previous = env.NODE_ENV;
  env.NODE_ENV = "production";
  if (previous === "development") {
    console.warn("[resux] NODE_ENV was development. resux build overrides it to production for the client output.");
  }
  return true;
}

export function createResuxNodeHandler(options: ResuxNodeHandlerOptions = {}) {
  // A deployment's app root is where its build output is, not where the host started the process. Started from `/`, from
  // a supervisor's directory or by an absolute path, the server still has to find the report and the policy its own
  // build wrote; resolving from `process.cwd()` refused such a start for a report that was present.
  const appRoot = path.resolve(
    options.appRoot ?? findApplicationRootFromModule(options.moduleDir ?? ownModuleDir()) ?? process.cwd(),
  );
  const outDir = path.resolve(
    options.outDir ?? resolveBuildDirFromShippedConfig(appRoot, options.moduleDir ?? ownModuleDir()),
  );
  const buildOptions: BuildOptions = {};

  if (typeof options.localFetch === "function") {
    (globalThis as Record<symbol, unknown>)[Symbol.for("resux.localFetch")] = options.localFetch;
  }

  // Run framework-level safety and compliance checks
  enforceProductionServerGuard(outDir);

  return (request: IncomingMessage, response: ServerResponse): void => {
    void handleRequest(request, response, {
      appRoot,
      outDir,
      dev: false,
      buildOptions,
      securityHeaders: options.securityHeaders ?? true,
      hooks: options.hooks,
    });
  };
}

/**
 * A failure the CLI can explain to the person who caused it: a flag it does not have, a value it cannot use, a project
 * that is not a Resux project, a dependency that is not installed. These print as a sentence (and, when there is one, a
 * hint that names the fix) instead of a Node stack trace through a resolver, which tells a stranger nothing about what
 * to do next. Anything else keeps its stack: a stack is the only evidence for a failure the CLI did not plan for.
 */
export class ResuxCliError extends Error {
  readonly hint?: string;

  constructor(message: string, options: { hint?: string; cause?: unknown } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "ResuxCliError";
    this.hint = options.hint;
  }
}

// Set by --debug: a failure the CLI already explained keeps its stack trace under it, for the person who wants to know
// where in the CLI the sentence came from.
let cliDebugEnabled = false;

/**
 * The module a resolution failure could not find, or null when the failure is not one. Node reports both the CJS and
 * the ESM form with the specifier in the message, so the message is the only place the name is available.
 */
function missingModuleSpecifier(error: unknown): string | null {
  if (!(error instanceof Error)) {
    return null;
  }
  const code = (error as NodeJS.ErrnoException).code;
  if (code !== "MODULE_NOT_FOUND" && code !== "ERR_MODULE_NOT_FOUND") {
    return null;
  }
  const match = /Cannot find (?:package|module) '([^']+)'/.exec(error.message);
  return match ? match[1] : null;
}

/**
 * The package a bare specifier names, or null when the specifier is not one. A relative path, an absolute path, a file
 * URL and a node: builtin are all resolution failures too, and none of them is a package a reader can install: telling
 * someone `Cannot find the "" package` for "/tmp/x.mjs" is worse than the stack it replaced.
 */
function packageNameFromSpecifier(specifier: string): string | null {
  if (specifier === "" || specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("node:")) {
    return null;
  }
  if (specifier.includes("://")) {
    return null;
  }
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : (specifier.split("/")[0] ?? null);
}

/**
 * What a failure prints, line by line. Exported so the three cases can be pinned by a test rather than by reading:
 * a condition the CLI explains, a package that is not installed, and a failure the CLI did not plan for, which keeps
 * its stack because the stack is the only evidence there is.
 */
export function describeCliError(error: unknown): string[] {
  if (error instanceof ResuxCliError) {
    const lines = [`\x1b[31m${error.message}\x1b[0m`];
    if (error.hint) {
      lines.push(error.hint);
    }
    if (cliDebugEnabled && error.stack) {
      lines.push(error.stack);
    }
    return lines;
  }
  const specifier = missingModuleSpecifier(error);
  const packageName = specifier === null ? null : packageNameFromSpecifier(specifier);
  if (packageName) {
    const lines = [
      `\x1b[31mCannot find the "${packageName}" package from this project. Run "npm install" where the project's `
      + `package.json is, or install it with "npm install ${packageName}", and run the command again.\x1b[0m`,
    ];
    if (cliDebugEnabled && error instanceof Error && error.stack) {
      lines.push(error.stack);
    }
    return lines;
  }
  return [String(error instanceof Error ? (error.stack ?? error.message) : error)];
}

function reportCliError(error: unknown): void {
  process.exitCode = 1;
  for (const line of describeCliError(error)) {
    console.error(line);
  }
}

/**
 * The dev server's halal overlay, decided on the same tree `check` and the build guard scan.
 *
 * The overlay is what a developer sees in the browser while `resux dev` runs. Scanning the build directory here showed
 * a blocking overlay for a project whose own sources are clean, on a file the framework had just written - a red screen
 * naming generated code as the violation, while `check` on the same project said allowed.
 */
export async function resolveDevHalalOverlay(appRoot: string, outDir: string): Promise<string | null> {
  let mainConfig: Record<string, any> = {};
  const policy = await loadProjectPolicy(appRoot, { captureMainConfig: (config) => { mainConfig = config; } });
  const scanned = scanProject(appRoot, {
    buildDir: resolveScanBuildDir(appRoot, outDir),
    i18nMessages: i18nMessageSourcesFromConfig(mainConfig),
  });
  const report = evaluateRules(scanned, policy);
  return report.status === "allowed" ? null : formatBrowserOverlayScript(report);
}

/**
 * Whether this run serves the default security headers.
 *
 * A production server (`preview`, `start`, and the artifact a `build` writes) sends them; the dev server does not, because
 * the pages it serves are the developer's own work in progress and a header that blocks an inline script turns a dev
 * loop into a mystery. The flags win over both: `--security-headers` turns them on in dev, `--no-security-headers` turns
 * them off on a production server for a host or reverse proxy that owns them.
 */
export function resolveSecurityHeaders(command: string, flag: boolean | undefined): boolean {
  return flag ?? command !== "dev";
}

/**
 * The address the banner prints.
 *
 * `--https` changes the scheme in the URL the server advertises, not the transport it listens on, and the CLI warns
 * about exactly that when the flag is set. Keeping the rule in one function is what lets a test hold the scheme to the
 * flag without starting a listener.
 */
export function formatServerUrl(options: { https?: boolean; host?: string; port: number }): string {
  const protocol = options.https ? "https" : "http";
  const host = options.host ?? "localhost";
  // An IPv6 literal is not a hostname with a port after it: `http://:::3000` parses as neither, so the address the
  // server actually bound has to be bracketed before it goes in a URL.
  const authority = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${protocol}://${authority}:${options.port}`;
}

export async function runResuxCli(args: string[]): Promise<void> {
  // Per invocation, not per process: the flag is set while parsing this call's arguments and must not survive into the
  // next one, which is what a module-level flag does when a test or a long-lived caller runs the CLI twice.
  cliDebugEnabled = false;
  // Every command runs inside one catch, so a condition the CLI can explain reads as a sentence wherever it is raised:
  // an option read before the command body starts used to escape the body's own catch and print a stack trace. A
  // failure the CLI cannot explain is rethrown untouched, because unwinding it is the only evidence there is.
  try {
    await runResuxCliCommand(args);
  } catch (error) {
    if (error instanceof ResuxCliError || missingModuleSpecifier(error) !== null) {
      reportCliError(error);
      return;
    }
    throw error;
  }
}

async function runResuxCliCommand(args: string[]): Promise<void> {
  // `resux halal --help` used to land in the generic help, which names no halal command at all: the one place a
  // developer looks for the subcommands was the one place they were missing.
  if (args[0] === "halal" && args.slice(1).some((arg) => arg === "--help" || arg === "-h")) {
    printHalalHelp();
    return;
  }

  const command = readCommand(args);
  const commandArgs = command === args[0] ? args.slice(1) : args;

  if (command === "help") {
    printHelp();
    return;
  }

  if (command === "version") {
    console.log(version);
    return;
  }

  if (command === "init" || command === "create") {
    // The creator writes its own answers: an unknown flag, a template name that does not exist, a target directory it
    // refuses to empty. Print the message it wrote and stop, the way the halal branch below does for a policy it
    // rejected, instead of unwinding a Node stack trace at someone who typed one word wrong.
    try {
      await runCreateResux(commandArgs);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    }
    return;
  }

  if (command === "halal") {
    const subcommand = commandArgs[0];
    // A policy the validator rejects is a configuration decision, not a crash: it already names the field, why it
    // cannot be set and what to use instead. Print that and stop the way the build guard does, instead of unwinding a
    // Node stack trace at someone who wrote one line of config.
    try {
      const cliOptions = readCliOptions(commandArgs.slice(1), subcommand);
      const appRoot = path.resolve(cliOptions.appRoot);
      loadProjectDotEnv(appRoot);
      const resolvedBuildDir = normalizeResuxGeneratedPath(await resolveConfiguredBuildDir(appRoot));
      const outDir = path.resolve(appRoot, resolvedBuildDir);

      if (subcommand === "check") {
        const ok = await runHalalCheck(appRoot, outDir);
        if (!ok) process.exit(1);
        return;
      }
      if (subcommand === "report") {
        await runHalalReport(appRoot, outDir);
        return;
      }
      if (subcommand === "explain") {
        await runHalalExplain(appRoot, outDir);
        return;
      }
      if (subcommand === "submit-review") {
        await runHalalSubmitReview(appRoot, outDir);
        return;
      }
      if (subcommand === "verify-review") {
        const ok = await runHalalVerifyReview(appRoot, outDir);
        if (!ok) process.exit(1);
        return;
      }
      console.error(`Unknown halal subcommand "${subcommand}". Allowed: check, report, explain, submit-review, verify-review`);
      process.exit(1);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Only a rejection the halal layer wrote is a configuration answer. Anything else is a real failure and keeps
      // its stack trace.
      if (!message.startsWith("[resux-halal-core]")) {
        throw error;
      }
      console.error(`\x1b[31m${message}\x1b[0m`);
      process.exit(1);
    }
    return;
  }

  const cliOptions = readCliOptions(commandArgs, command);
  const appRoot = path.resolve(cliOptions.appRoot);
  loadProjectDotEnv(appRoot);
  forceProductionForBuild(command);
  const resolvedBuildDir = normalizeResuxGeneratedPath(await resolveConfiguredBuildDir(appRoot));
  const outDir = path.resolve(appRoot, resolvedBuildDir);
  const buildOptions: BuildOptions = {
    traceBuild: cliOptions.traceBuild === true
  };
  const resuxCore = createResux({ rootDir: appRoot, buildDir: outDir, config: {} });
  buildOptions.hooks = resuxCore.hooks;
  const securityHeaders = resolveSecurityHeaders(command, cliOptions.securityHeaders);
  const port = readPort(cliOptions.port ?? process.env.PORT, 3000);
  const tailwind = await resolveTailwindPipeline(appRoot);

  if (cliOptions.traceBuild) {
    process.env.RESUX_TRACE_BUILD = "1";
  }
  if (cliOptions.https) {
    console.warn("resux --https currently enables HTTPS URLs for routing/open but uses HTTP local server transport.");
  }
  if (cliOptions.debug) {
    console.log(
      `[resux:debug] command=${command} root=${appRoot} outDir=${outDir} port=${port} host=${cliOptions.host ?? "localhost"}`,
    );
  }

  try {
    // Every command that writes scaffold files runs only inside a Resux project. A directory that carries none of the
    // markers is refused here, before the first file lands, instead of being scaffolded into and then failing inside a
    // resolver because the nitro.config.ts just written imports resuxjs and resuxjs is not installed there.
    if (
      command === "dev"
      || command === "build"
      || command === "preview"
      || command === "start"
      || command === "prepare"
      || command === "compile"
      || command === "deploy"
      || (command === "check" && cliOptions.fix === true)
    ) {
      await assertResuxProject(command, appRoot);
    }

    if (command === "dev" || command === "build" || command === "preview" || command === "start" || command === "prepare") {
      const safeFiles = await ensureSafeProjectFiles(appRoot, { fix: true });
      for (const created of safeFiles.created) {
        console.log(`Created missing safe file: ${created}`);
      }
      for (const updated of safeFiles.updated) {
        console.log(`Updated safe file: ${updated}`);
      }
    }

    if (
      command === "dev"
      || command === "build"
      || command === "preview"
      || command === "start"
      || command === "prepare"
    ) {
      await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true || command === "dev" });
      await ensureGeneratedPlaceholders(appRoot, outDir);
      await ensureNitroBuildFiles(appRoot);
    }

    if (command === "build") {
      warnOnSymlinkedFramework(appRoot);
      // The guard needs to know whether this build targets a real deployment: a report served in production must be
      // signed with a secret. The local default target keeps the warning, so a local build is not broken by this.
      const halalDeployment = await resolveDeployment(appRoot, outDir, process.env);
      await enforceBuildGuard(appRoot, outDir, {
        deployTarget: halalDeployment.target,
        deployReason: halalDeployment.reason,
        deployTargetIsProduction: halalDeployment.isProductionDeployment,
      });
      // Module-emitted public files are rebuilt from scratch, so a file whose module was removed does not survive the build.
      await rm(path.join(path.resolve(outDir), "public"), { recursive: true, force: true });
      await runTailwindBuild(appRoot, tailwind, true);
      const result = await runCompilerBuild(appRoot, outDir, {
        ...buildOptions,
        vite: "build",
        // enforceBuildGuard wrote this build's report a few lines up.
        halalReportHandled: true,
      });
      await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true });
      await ensureGeneratedPlaceholders(appRoot, outDir);
      await ensureNitroBuildFiles(appRoot, { updatePrerender: true });
      await runNitroBuild(appRoot, outDir, buildOptions, result.contributions);
      // The policy the build enforced, beside the Nitro output too: Nitro's own copy of the config is bundled from the
      // project's module and does not carry what the build folded in from resux.halal.config.ts.
      mirrorFoldedPolicyIntoBuiltOutput(appRoot, outDir);
      // Fires after Nitro, when the prerendered HTML and the copied public files exist: a module that needs rendered
      // pages (llms-full.txt, an AI delivery report) cannot act earlier, because Nitro replaces .output/public.
      await buildOptions.hooks?.callHook("build:finished", { appRoot, outDir, mode: "build" });
      // The deploy target decides which artefact this build wrote, so the pass is told the target rather than left to
      // guess from whichever output directory happens to exist.
      await enforceBuiltOutputGuard(appRoot, outDir, halalDeployment.target);
      // Last, after every pass that can rewrite the report: the artifact has to be one a start accepts.
      enforceBuildReportGuard(outDir);
      // The completed-build line goes after every step that can fail. Printed earlier, it told a user the build was
      // done and then showed them the error, which is worse than saying nothing: the reassurance is the part they read.
      console.log(
        `Built ${result.routes.length} route(s) into ${path.relative(process.cwd(), outDir)}`,
      );
    } else if (command === "compile") {
      // A compile writes the report a start reads, so it answers the same question a build does: is this a deployment.
      const halalCompileDeployment = await resolveDeployment(appRoot, outDir, process.env);
      await enforceBuildGuard(appRoot, outDir, {
        deployTarget: halalCompileDeployment.target,
        deployReason: halalCompileDeployment.reason,
        deployTargetIsProduction: halalCompileDeployment.isProductionDeployment,
      });
      await runTailwindBuild(appRoot, tailwind, true);
      const result = await runCompilerBuild(appRoot, outDir, {
        ...buildOptions,
        vite: "build",
        // enforceBuildGuard wrote this compile's report a few lines up.
        halalReportHandled: true,
      });
      await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true });
      await ensureGeneratedPlaceholders(appRoot, outDir);
      // The same record a build leaves: a start identifies the output it enforces by it, not by the directory's shape.
      mirrorFoldedPolicyIntoBuiltOutput(appRoot, outDir);
      console.log(
        `Compiled ${result.routes.length} route(s) into ${path.relative(process.cwd(), outDir)}`,
      );
    } else if (command === "deploy") {
      enforceDeploymentGuard(outDir);
      await generateDeploymentFiles(
        appRoot,
        cliOptions.deployPreset,
        cliOptions.force,
      );
    } else if (command === "inspect") {
      await inspectProject(appRoot, outDir, buildOptions, cliOptions.json, cliOptions.inspectTarget);
    } else if (command === "check") {
      const report = await checkProject(appRoot, outDir, { fix: cliOptions.fix, debug: cliOptions.debug });
      const aiDelivery = cliOptions.aiDelivery
        ? await scanAiDelivery(path.join(appRoot, ".output", "public"))
        : null;
      if (cliOptions.json) {
        console.log(JSON.stringify(aiDelivery ? { ...report, aiDelivery } : report, null, 2));
      } else {
        console.log(`Resux check: ${report.ok ? "ok" : "issues found"}`);
        console.log(`Root: ${report.appRoot}`);
        if (report.details.createdSafeFiles && Array.isArray(report.details.createdSafeFiles) && report.details.createdSafeFiles.length > 0) {
          console.log("\nCreated safe files");
          for (const created of report.details.createdSafeFiles as string[]) {
            console.log(`  - ${created}`);
          }
        }
        if (report.details.updatedSafeFiles && Array.isArray(report.details.updatedSafeFiles) && report.details.updatedSafeFiles.length > 0) {
          console.log("\nUpdated safe files");
          for (const updated of report.details.updatedSafeFiles as string[]) {
            console.log(`  - ${updated}`);
          }
        }
        if (
          report.details.createdGeneratedDirs
          && Array.isArray(report.details.createdGeneratedDirs)
          && report.details.createdGeneratedDirs.length > 0
        ) {
          console.log("\nCreated generated directories");
          for (const createdDir of report.details.createdGeneratedDirs as string[]) {
            console.log(`  - ${createdDir}`);
          }
        }
        if (
          report.details.createdGeneratedPlaceholders
          && Array.isArray(report.details.createdGeneratedPlaceholders)
          && report.details.createdGeneratedPlaceholders.length > 0
        ) {
          console.log("\nCreated generated placeholders");
          for (const createdPlaceholder of report.details.createdGeneratedPlaceholders as string[]) {
            console.log(`  - ${createdPlaceholder}`);
          }
        }
        if (report.errors.length) {
          console.log("\nErrors");
          for (const error of report.errors) {
            console.log(`  - ${error}`);
          }
        }
        if (report.warnings.length) {
          console.log("\nWarnings");
          for (const warning of report.warnings) {
            console.log(`  - ${warning}`);
          }
        }
        if (aiDelivery) {
          // The check does not load the app config, so it cannot know the policy; the note about agents robots.txt cannot stop applies to any policy but "open".
          console.log(`\nAI delivery\n${formatAiDeliveryReport(aiDelivery, robotsBypassAgents("closed"))}`);
        }
      }
      if (!report.ok) {
        process.exitCode = 1;
      }
    } else if (command === "prepare") {
      await runTailwindBuild(appRoot, tailwind, false);
      await runCompilerBuild(appRoot, outDir, { ...buildOptions, vite: "build" });
      await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true });
      await ensureGeneratedPlaceholders(appRoot, outDir);
      await ensureNitroBuildFiles(appRoot, { updatePrerender: true });
      await ensureEnvDtsTypeReferences(appRoot, outDir);
      const report = await checkProject(appRoot, outDir, { fix: false, debug: cliOptions.debug });
      if (!report.ok) {
        throw new ResuxCliError(
          "resux prepare failed validation.",
          { hint: "Run \"resux check --fix\" and retry." },
        );
      }
      console.log(`Prepared Resux project at ${path.relative(process.cwd(), appRoot) || "."}.`);
    } else if (command === "dev") {
      warnOnSymlinkedFramework(appRoot);
      await enforceDevGuard(appRoot, outDir);
      devHalalOverlayScript = (await resolveDevHalalOverlay(appRoot, outDir)) ?? "";
      await runTailwindBuild(appRoot, tailwind, false);
      startTailwindWatch(appRoot, tailwind);
      // A compile error in one file used to end the process here, before anything listened: the person saw
      // "connection refused" in the browser and the reason only in a terminal they were not watching. The server
      // comes up either way and serves the compiler's message until the file is fixed and the watcher rebuilds.
      const devBuildState: { error?: string } = {};
      let devBuildResult: Awaited<ReturnType<typeof runCompilerBuild>> | undefined;
      try {
        devBuildResult = await runCompilerBuild(appRoot, outDir, { ...buildOptions, vite: "dev" });
      } catch (error) {
        if (!isResuxCompileError(error)) {
          throw error;
        }
        devBuildState.error = (error as Error).message;
        console.error((error as Error).stack ?? (error as Error).message);
      }
      await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true });
      await ensureGeneratedPlaceholders(appRoot, outDir);
      await ensureNitroBuildFiles(appRoot, { updatePrerender: true });
      const vite = await startViteDevServer(outDir, buildOptions, cliOptions, devBuildResult?.contributions);
      startDevWatcher(vite, appRoot, outDir, buildOptions, devBuildState);
      await startServer({
        appRoot,
        outDir,
        port,
        host: cliOptions.host,
        open: cliOptions.open === true,
        https: cliOptions.https === true,
        dev: true,
        buildOptions,
        vite,
        securityHeaders,
        devBuildState,
      });
    } else if (command === "preview" || command === "start") {
      warnOnSymlinkedFramework(appRoot);
      // Only an explicit loopback --host serves nothing beyond this machine: with no --host the server listens on
      // every interface, so the report really is reachable from elsewhere and the warning stays.
      enforcePreviewGuard(outDir, { localOnly: bindsToLoopbackOnly(cliOptions.host) });
      if (await previewNeedsBuild(outDir, buildOptions)) {
        await runTailwindBuild(appRoot, tailwind, true);
        await runCompilerBuild(appRoot, outDir, { ...buildOptions, vite: "build" });
        await ensureGeneratedDirectories(appRoot, outDir, { debug: cliOptions.debug === true });
        await ensureGeneratedPlaceholders(appRoot, outDir);
        // A start reads its policy from the output this just wrote, and identifies it by the record the build leaves.
        mirrorFoldedPolicyIntoBuiltOutput(appRoot, outDir);
      }
      await startServer({
        appRoot,
        outDir,
        port,
        host: cliOptions.host,
        open: cliOptions.open === true,
        https: cliOptions.https === true,
        dev: false,
        label: command === "start" ? "start" : "preview",
        buildOptions,
        securityHeaders,
      });
    } else {
      console.error(
        `Unknown command "${command}". Run resux --help for usage.`,
      );
      process.exitCode = 1;
    }
  } catch (error) {
    reportCliError(error);
  }
}

async function resolveTailwindPipeline(
  appRoot: string,
): Promise<TailwindPipeline | null> {
  const inputFile = path.join(appRoot, "assets", "css", "tailwind.css");
  if (!(await exists(inputFile))) {
    return null;
  }

  const outputFile = path.join(appRoot, "public", "tailwind.css");
  const configFile = await firstExistingPath([
    path.join(appRoot, "tailwind.config.ts"),
    path.join(appRoot, "tailwind.config.js"),
    path.join(appRoot, "tailwind.config.mjs"),
    path.join(appRoot, "tailwind.config.cjs"),
  ]);
  const cliFile = await resolveTailwindCliFile(appRoot);

  return {
    cliFile,
    inputFile,
    outputFile,
    configFile: configFile ?? undefined,
  };
}

async function resolveTailwindCliFile(appRoot: string): Promise<string> {
  try {
    const appRequire = createRequire(path.join(appRoot, "package.json"));
    const packageJsonPath = appRequire.resolve("tailwindcss/package.json");
    const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8")) as {
      bin?: string | Record<string, string>;
    };
    const binValue =
      typeof packageJson.bin === "string"
        ? packageJson.bin
        : typeof packageJson.bin?.tailwindcss === "string"
          ? packageJson.bin.tailwindcss
          : Object.values(packageJson.bin ?? {})[0];

    if (!binValue) {
      throw new ResuxCliError("tailwindcss package does not expose a CLI binary.");
    }

    return path.resolve(path.dirname(packageJsonPath), binValue);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ResuxCliError(
      `Detected assets/css/tailwind.css but could not resolve the tailwindcss CLI from this app. Install it in the app's dependencies. ${reason}`,
    );
  }
}

async function runTailwindBuild(
  appRoot: string,
  pipeline: TailwindPipeline | null,
  minify: boolean,
): Promise<void> {
  if (!pipeline) {
    return;
  }

  await mkdir(path.dirname(pipeline.outputFile), { recursive: true });
  const args = [
    pipeline.cliFile,
    "-i",
    pipeline.inputFile,
    "-o",
    pipeline.outputFile,
    ...(pipeline.configFile ? ["--config", pipeline.configFile] : []),
    ...(minify ? ["--minify"] : []),
  ];

  await runChildProcess(process.execPath, args, appRoot);
  console.log(
    `Tailwind build ${minify ? "(minified) " : ""}${path.relative(appRoot, pipeline.inputFile)} -> ${path.relative(appRoot, pipeline.outputFile)}`,
  );
}

function startTailwindWatch(
  appRoot: string,
  pipeline: TailwindPipeline | null,
): ChildProcess | null {
  if (!pipeline) {
    return null;
  }

  const args = [
    pipeline.cliFile,
    "-i",
    pipeline.inputFile,
    "-o",
    pipeline.outputFile,
    ...(pipeline.configFile ? ["--config", pipeline.configFile] : []),
    "--watch",
  ];
  const child = spawn(process.execPath, args, {
    cwd: appRoot,
    stdio: "inherit",
    env: process.env,
    shell: false,
  });

  console.log(
    `Tailwind watch ${path.relative(appRoot, pipeline.inputFile)} -> ${path.relative(appRoot, pipeline.outputFile)}`,
  );

  child.on("exit", (code, signal) => {
    if (signal || code === null || code === 0) {
      return;
    }

    console.error(`Tailwind watch exited with code ${code}.`);
    process.exit(code ?? 1);
  });

  const stop = () => {
    if (!child.killed && child.exitCode === null) {
      child.kill("SIGTERM");
    }
  };

  process.once("exit", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  process.once("SIGHUP", stop);

  return child;
}

async function runChildProcess(
  command: string,
  args: string[],
  cwd: string,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      stdio: "inherit",
      env: process.env,
      shell: false,
    });

    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `${path.basename(command)} ${args.join(" ")} exited with code ${code ?? "unknown"}.`,
          ),
        );
      }
    });
  });
}

async function firstExistingPath(paths: string[]): Promise<string | null> {
  for (const candidate of paths) {
    if (await exists(candidate)) {
      return candidate;
    }
  }

  return null;
}

function isMainModule(): boolean {
  return process.argv[1]
    ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
    : false;
}

function readCommand(args: string[]): string {
  const first = args[0];

  if (first === "init" || first === "create") {
    return first;
  }

  if (args.includes("--help") || args.includes("-h")) {
    return "help";
  }

  if (args.includes("--version") || args.includes("-v")) {
    return "version";
  }

  if (!first || first.startsWith("-")) {
    return "dev";
  }

  if (first === "help" || first === "version") {
    return first;
  }

  return first;
}

function readCliOptions(args: string[], command?: string): CliOptions {
  let appRoot = process.cwd();
  let port: string | undefined;
  let host: string | undefined;
  let open: boolean | undefined;
  let https: boolean | undefined;
  let debug: boolean | undefined;
  let traceBuild: boolean | undefined;
  let inspectTarget: string | undefined;
  let securityHeaders: boolean | undefined;
  let json = false;
  let deployPreset: DeployPreset = "node";
  let force = false;
  let fix = false;
  let aiDelivery = false;
  const inspectTargets = new Set(["routes", "plugins", "enhancements", "middleware", "imports", "components", "build", "images", "server", "packages", "templates", "bundles", "seo"]);

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--security-headers") {
      securityHeaders = true;
    } else if (arg === "--no-security-headers") {
      securityHeaders = false;
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--preset") {
      deployPreset = readDeployPreset(
        readRequiredOptionValue(args[++index], arg),
      );
    } else if (arg.startsWith("--preset=")) {
      deployPreset = readDeployPreset(arg.slice("--preset=".length));
    } else if (arg === "--force") {
      force = true;
    } else if (arg === "--fix") {
      fix = true;
    } else if (arg === "--ai-delivery") {
      aiDelivery = true;
    } else if (arg === "--port" || arg === "-p") {
      port = readRequiredOptionValue(args[++index], arg);
    } else if (arg.startsWith("--port=")) {
      port = arg.slice("--port=".length);
    } else if (arg === "--host") {
      host = readRequiredOptionValue(args[++index], arg);
    } else if (arg.startsWith("--host=")) {
      host = arg.slice("--host=".length);
    } else if (arg === "--open") {
      open = true;
    } else if (arg === "--https") {
      https = true;
    } else if (arg === "--debug") {
      debug = true;
      // Set here rather than after the loop: an unknown option a few arguments later is exactly the failure someone
      // passes --debug to see the stack of, and it throws before the loop ends.
      cliDebugEnabled = true;
    } else if (arg === "--trace-resume" || arg === "--trace-routes") {
      const replacement = arg === "--trace-resume" ? "resux inspect bundles" : "resux inspect routes";
      throw new ResuxCliError(`${arg} never produced trace output and has been removed. Run ${replacement} instead.`);
    } else if (arg === "--trace-build") {
      traceBuild = true;
    } else if (arg.startsWith("-")) {
      throw new ResuxCliError(`Unknown option "${arg}". Run resux --help for usage.`);
    } else if (!arg.startsWith("-")) {
      if (command === "inspect" && inspectTargets.has(arg)) {
        inspectTarget = arg;
      } else if (appRoot === process.cwd()) {
        appRoot = arg;
      } else if (command === "inspect" && !inspectTarget) {
        inspectTarget = arg;
      } else {
        appRoot = arg;
      }
    }
  }

  cliDebugEnabled = debug === true;

  return {
    appRoot,
    port,
    host,
    open,
    https,
    debug,
    traceBuild,
    inspectTarget,
    securityHeaders,
    json,
    deployPreset,
    force,
    fix,
    aiDelivery,
  };
}

function readRequiredOptionValue(
  value: string | undefined,
  option: string,
): string {
  if (!value || value.startsWith("-")) {
    throw new ResuxCliError(`${option} needs a value.`);
  }
  return value;
}

async function resolveConfiguredBuildDir(appRoot: string): Promise<string> {
  const candidates = [
    path.join(appRoot, "resux.config.ts"),
    path.join(appRoot, "resux.config.mjs"),
    path.join(appRoot, "resux.config.js"),
  ];

  for (const candidate of candidates) {
    if (!(await exists(candidate))) {
      continue;
    }
    try {
      const source = await readFile(candidate, "utf8");
      const match = /buildDir\s*:\s*["'`]([^"'`]+)["'`]/.exec(source);
      if (match?.[1]) {
        return match[1];
      }
    } catch {
      // Fall back to default buildDir.
    }
  }

  return ".resux";
}

export function readDeployPreset(value: string): DeployPreset {
  if (value === "node" || value === "docker" || value === "nitro") {
    return value;
  }
  throw new ResuxCliError(
    `Unknown deploy preset "${value}". Expected "node", "docker", or "nitro".`,
  );
}

async function previewNeedsBuild(
  outDir: string,
  buildOptions: BuildOptions,
): Promise<boolean> {
  if (!(await exists(path.join(outDir, "server", "manifest.mjs")))) {
    return true;
  }

  try {
    const manifest = JSON.parse(
      await readFile(path.join(outDir, "manifest.json"), "utf8"),
    ) as {
      features?: BuildOptions;
      components?: Array<{ id?: string }>;
      plugins?: Array<{ id?: string; mode?: string }>;
      middleware?: Array<{ id?: string; mode?: string }>;
      vueIslands?: Array<{ name?: string }>;
    };
    if (
      manifest.features?.vite !== "build" ||
      manifest.features?.server !== "bundle"
    ) {
      return true;
    }
    const requiredAssets = collectRequiredPreviewAssets(manifest);
    for (const relativePath of requiredAssets) {
      if (!(await exists(path.join(outDir, relativePath)))) {
        if (process.env.RESUX_TRACE_BUILD === "1") {
          console.warn(
            `[resux:trace-build] preview rebuild required, missing asset: ${relativePath}`,
          );
        }
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

function collectRequiredPreviewAssets(manifest: {
  components?: Array<{ id?: string }>;
  plugins?: Array<{ id?: string; mode?: string }>;
  middleware?: Array<{ id?: string; mode?: string }>;
  vueIslands?: Array<{ name?: string }>;
}): string[] {
  const required = new Set<string>(["client/runtime-client.mjs", "client/client-enhancements.mjs"]);
  const componentEntries = Array.isArray(manifest.components)
    ? manifest.components
    : [];
  const pluginEntries = Array.isArray(manifest.plugins) ? manifest.plugins : [];
  const middlewareEntries = Array.isArray(manifest.middleware)
    ? manifest.middleware
    : [];
  const islandEntries = Array.isArray(manifest.vueIslands)
    ? manifest.vueIslands
    : [];

  for (const component of componentEntries) {
    if (!component?.id) {
      continue;
    }
    required.add(`client/handlers/${component.id}.mjs`);
  }
  for (const plugin of pluginEntries) {
    if (!plugin?.id || plugin.mode === "server") {
      continue;
    }
    required.add(`client/plugins/${plugin.id}.mjs`);
  }
  for (const middleware of middlewareEntries) {
    if (!middleware?.id || middleware.mode === "server") {
      continue;
    }
    required.add(`client/middleware/${middleware.id}.mjs`);
  }
  for (const island of islandEntries) {
    if (!island?.name) {
      continue;
    }
    required.add(`client/vue-islands/${island.name}.mjs`);
  }

  return [...required];
}

async function readJsonFile<T>(file: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readGeneratedDefaultExport<T>(file: string): Promise<T | null> {
  if (!(await exists(file))) {
    return null;
  }
  try {
    const imported = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
    return (imported.default ?? null) as T | null;
  } catch {
    return null;
  }
}

async function listRelativeFiles(dir: string, rootDir = dir): Promise<string[]> {
  if (!(await exists(dir))) {
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await listRelativeFiles(fullPath, rootDir));
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    files.push(normalizePath(path.relative(rootDir, fullPath)));
  }
  return files.sort((left, right) => left.localeCompare(right));
}

function normalizePath(value: string): string {
  return value.split(path.sep).join("/");
}

async function inspectProject(
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  json = false,
  target?: string,
): Promise<void> {
  if (await previewNeedsBuild(outDir, buildOptions)) {
    await runCompilerBuild(appRoot, outDir, { ...buildOptions, vite: "build" });
  }

  const manifest = JSON.parse(
    await readFile(path.join(outDir, "manifest.json"), "utf8"),
  ) as {
    routes?: Array<{ path: string; file: string }>;
    components?: unknown[];
    layouts?: unknown[];
    plugins?: unknown[];
    clientEnhancements?: unknown[];
    middleware?: unknown[];
    serverMiddleware?: unknown[];
    serverHandlers?: Array<{ path: string; method?: string; file: string }>;
    routeRules?: Record<string, unknown>;
    features?: BuildOptions;
  };
  const buildManifest = await readJsonFile<Record<string, unknown>>(path.join(outDir, "manifest", "build-manifest.json"));
  const imports = await readGeneratedDefaultExport<Array<Record<string, unknown>>>(path.join(outDir, "imports.mjs"));
  const templateFiles = await listRelativeFiles(path.join(outDir, "templates"));
  const bundleClientFiles = await listRelativeFiles(path.join(outDir, "client"));
  const bundleServerFiles = await listRelativeFiles(path.join(outDir, "server-bundle"));
  const components = manifest.components ?? [];
  const plugins = manifest.plugins ?? [];
  const clientEnhancements = manifest.clientEnhancements ?? [];
  const middleware = manifest.middleware ?? [];
  const serverHandlers = manifest.serverHandlers ?? [];
  const packages = Array.isArray((buildManifest ?? {}).packages)
    ? (buildManifest as { packages: unknown[] }).packages
    : [];
  const routeRules = manifest.routeRules ?? {};
  const seo = await inspectSeoMetadata(appRoot, manifest.routes ?? [], packages);

  const summary = {
    appRoot,
    outDir,
    counts: {
      routes: manifest.routes?.length ?? 0,
      components: manifest.components?.length ?? 0,
      layouts: manifest.layouts?.length ?? 0,
      plugins: manifest.plugins?.length ?? 0,
      clientEnhancements: clientEnhancements.length,
      middleware: manifest.middleware?.length ?? 0,
      serverMiddleware: manifest.serverMiddleware?.length ?? 0,
      serverHandlers: manifest.serverHandlers?.length ?? 0,
      routeRules: Object.keys(routeRules).length,
    },
    features: {
      vite: manifest.features?.vite ?? "build",
      server: manifest.features?.server ?? "modules",
    },
    routes: manifest.routes ?? [],
    serverHandlers,
    routeRules,
    build: buildManifest ?? {},
    imports: imports ?? [],
    components,
    plugins,
    clientEnhancements,
    middleware,
    packages,
    templates: templateFiles,
    bundles: {
      client: bundleClientFiles,
      server: bundleServerFiles,
    },
    images: {
      routeRule: routeRules["/__resux/image"] ?? null,
      transforms: Array.isArray((buildManifest ?? {}).imageTransforms)
        ? (buildManifest as { imageTransforms: unknown[] }).imageTransforms
        : [],
    },
    server: {
      handlers: serverHandlers,
      middleware: manifest.serverMiddleware ?? [],
    },
    seo,
    diagnostics: createInspectDiagnostics(manifest),
  };

  const targetPayload = readInspectTarget(summary, target);

  if (json) {
    console.log(JSON.stringify(targetPayload ?? summary, null, 2));
    return;
  }

  if (targetPayload) {
    console.log(`Resux inspect target: ${target}`);
    console.log(JSON.stringify(targetPayload, null, 2));
    return;
  }

  console.log(`Resux app: ${summary.appRoot}`);
  console.log(`Build dir: ${summary.outDir}`);
  console.log(`Routes: ${summary.counts.routes}`);
  console.log(`Components: ${summary.counts.components}`);
  console.log(`Layouts: ${summary.counts.layouts}`);
  console.log(`Plugins: ${summary.counts.plugins}`);
  console.log(`Client enhancements: ${summary.counts.clientEnhancements}`);
  console.log(`Middleware: ${summary.counts.middleware}`);
  console.log(`Server middleware: ${summary.counts.serverMiddleware}`);
  console.log(`Server handlers: ${summary.counts.serverHandlers}`);
  console.log(`Route rules: ${summary.counts.routeRules}`);
  console.log(
    `Features: vite=${summary.features.vite}, server=${summary.features.server}`,
  );

  if (summary.diagnostics.length) {
    console.log("\nDiagnostics");
    for (const diagnostic of summary.diagnostics) {
      console.log(`  [${diagnostic.level}] ${diagnostic.message}`);
    }
  }

  if (summary.routes.length) {
    console.log("\nRoutes");
    for (const route of summary.routes) {
      console.log(`  ${route.path} -> ${path.relative(appRoot, route.file)}`);
    }
  }

  if (summary.serverHandlers.length) {
    console.log("\nServer handlers");
    for (const handler of summary.serverHandlers) {
      console.log(
        `  ${handler.method ? `${handler.method} ` : ""}${handler.path} -> ${path.relative(appRoot, handler.file)}`,
      );
    }
  }

  if (Object.keys(routeRules).length) {
    console.log("\nRoute rules");
    for (const [routePath, rule] of Object.entries(routeRules)) {
      console.log(`  ${routePath} ${JSON.stringify(rule)}`);
    }
  }
}

async function inspectSeoMetadata(
  appRoot: string,
  routes: Array<{ path: string; file: string }>,
  packages: unknown[],
): Promise<{
  pages: Array<{
    route: string;
    file: string;
    hasSeoMeta: boolean;
    hasHead: boolean;
    hasH1: boolean;
    hasMain: boolean;
    hasCanonical: boolean;
    hasClientOnlyBlock: boolean;
    warnings: string[];
  }>;
  warnings: string[];
  packageWarnings: string[];
}> {
  const pages: Array<{
    route: string;
    file: string;
    hasSeoMeta: boolean;
    hasHead: boolean;
    hasH1: boolean;
    hasMain: boolean;
    hasCanonical: boolean;
    hasClientOnlyBlock: boolean;
    warnings: string[];
  }> = [];
  const warnings: string[] = [];
  const packageWarnings: string[] = [];

  for (const route of routes) {
    let source = "";
    try {
      source = await readFile(route.file, "utf8");
    } catch {
      continue;
    }
    const hasSeoMeta = /useSeoMeta\s*\(/.test(source);
    const hasHead = /useHead\s*\(/.test(source);
    const hasH1 = /<h1[\s>]/i.test(source);
    const hasMain = /<main[\s>]/i.test(source);
    const hasCanonical = /canonical/i.test(source) || /rel\s*:\s*["']canonical["']/.test(source);
    const hasClientOnlyBlock = /<ClientOnly[\s>]/.test(source) || /<LazyClientOnly[\s>]/.test(source);
    const pageWarnings: string[] = [];
    if (!hasH1) {
      pageWarnings.push("Missing <h1> heading.");
    }
    if (!hasMain) {
      pageWarnings.push("Missing <main> landmark.");
    }
    if (!hasSeoMeta && !hasHead) {
      pageWarnings.push("Missing useSeoMeta()/useHead() metadata.");
    }
    if (hasClientOnlyBlock && /<ClientOnly[\s\S]*<main[\s>]/i.test(source)) {
      pageWarnings.push("ClientOnly appears to wrap a major content block. Prefer SSR-first content plus enhancement.");
    }
    if (route.path.startsWith("/package-tests") && !hasCanonical) {
      pageWarnings.push("Package demo page is missing canonical metadata.");
    }
    if (pageWarnings.length > 0) {
      warnings.push(`${route.path}: ${pageWarnings.join(" ")}`);
    }
    pages.push({
      route: route.path,
      file: path.relative(appRoot, route.file),
      hasSeoMeta,
      hasHead,
      hasH1,
      hasMain,
      hasCanonical,
      hasClientOnlyBlock,
      warnings: pageWarnings,
    });
  }

  for (const entry of packages) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const packageName = typeof (entry as { name?: unknown }).name === "string"
      ? (entry as { name: string }).name
      : "unknown";
    const packageEntryWarnings = Array.isArray((entry as { warnings?: unknown }).warnings)
      ? (entry as { warnings: unknown[] }).warnings
      : [];
    for (const warning of packageEntryWarnings) {
      packageWarnings.push(`${packageName}: ${String(warning)}`);
    }
  }

  return {
    pages,
    warnings,
    packageWarnings,
  };
}

function readInspectTarget(
  summary: {
    routes: unknown[];
    plugins: unknown[];
    clientEnhancements: unknown[];
    middleware: unknown[];
    imports: unknown[];
    components: unknown[];
    packages: unknown[];
    templates: unknown[];
    bundles: unknown;
    build: unknown;
    images: unknown;
    server: unknown;
    seo: unknown;
  },
  target?: string,
): unknown | null {
  if (!target) {
    return null;
  }
  if (target === "routes") return summary.routes;
  if (target === "plugins") return summary.plugins;
  if (target === "enhancements") return summary.clientEnhancements;
  if (target === "middleware") return summary.middleware;
  if (target === "imports") return summary.imports;
  if (target === "components") return summary.components;
  if (target === "packages") return summary.packages;
  if (target === "templates") return summary.templates;
  if (target === "bundles") return summary.bundles;
  if (target === "build") return summary.build;
  if (target === "images") return summary.images;
  if (target === "server") return summary.server;
  if (target === "seo") return summary.seo;
  return null;
}

function createInspectDiagnostics(manifest: {
  routes?: Array<{ path: string }>;
  serverHandlers?: Array<{ path: string }>;
  routeRules?: Record<string, unknown>;
}): Array<{ level: "info" | "warning"; message: string }> {
  const diagnostics: Array<{ level: "info" | "warning"; message: string }> = [];

  if (!manifest.routes?.length) {
    diagnostics.push({
      level: "warning",
      message: "No pages were discovered. Add .vue files under pages/.",
    });
  }
  if (!manifest.serverHandlers?.length) {
    diagnostics.push({
      level: "info",
      message:
        "No server handlers were discovered under server/api or server/routes.",
    });
  }
  if (!Object.keys(manifest.routeRules ?? {}).length) {
    diagnostics.push({
      level: "info",
      message: "No route rules are configured.",
    });
  }

  return diagnostics;
}

interface ResuxCheckReport {
  ok: boolean;
  appRoot: string;
  outDir: string;
  errors: string[];
  warnings: string[];
  details: Record<string, unknown>;
}

interface ResuxCheckOptions {
  fix?: boolean;
  debug?: boolean;
}

interface GeneratedDirectoryBootstrapResult {
  created: string[];
  missingBeforeCreation: string[];
}

function generatedRootPaths(appRoot: string, outDir: string): string[] {
  return [path.resolve(outDir), path.join(appRoot, ".resux-nitro"), path.join(appRoot, ".nitro")];
}

function generatedDirectoryPaths(appRoot: string, outDir: string): string[] {
  const absoluteOutDir = path.resolve(outDir);
  const resuxNitroDir = path.join(appRoot, ".resux-nitro");
  const nitroDir = path.join(appRoot, ".nitro");
  return [
    absoluteOutDir,
    path.join(absoluteOutDir, "dev"),
    path.join(absoluteOutDir, "cache"),
    path.join(absoluteOutDir, "types"),
    path.join(absoluteOutDir, "manifest"),
    path.join(absoluteOutDir, "vite-client"),
    path.join(absoluteOutDir, "public"),
    resuxNitroDir,
    path.join(resuxNitroDir, "cache"),
    path.join(resuxNitroDir, "types"),
    path.join(resuxNitroDir, "manifest"),
    nitroDir,
    path.join(nitroDir, "types"),
    path.join(nitroDir, "cache"),
  ];
}

function generatedPlaceholderFiles(appRoot: string, outDir: string): Array<{ file: string; contents: string }> {
  return [
    {
      file: path.join(outDir, "types", "resux.d.ts"),
      contents: GENERATED_DTS_PLACEHOLDER,
    },
    {
      file: path.join(outDir, "types", "imports.d.ts"),
      contents: GENERATED_DTS_PLACEHOLDER,
    },
    {
      file: path.join(outDir, "manifest", "routes.json"),
      contents: `${JSON.stringify({
        generatedBy: "resux",
        note: "Generated placeholder. Updated by `resux dev` or `resux build`.",
        routes: [],
      }, null, 2)}\n`,
    },
    {
      file: path.join(outDir, "manifest", "plugins.json"),
      contents: `${JSON.stringify({
        generatedBy: "resux",
        note: "Generated placeholder. Updated by `resux dev` or `resux build`.",
        plugins: [],
      }, null, 2)}\n`,
    },
    {
      file: path.join(outDir, "manifest", "middleware.json"),
      contents: `${JSON.stringify({
        generatedBy: "resux",
        note: "Generated placeholder. Updated by `resux dev` or `resux build`.",
        middleware: [],
      }, null, 2)}\n`,
    },
    {
      file: path.join(appRoot, ".resux-nitro", "manifest", "server-handlers.json"),
      contents: `${JSON.stringify({
        generatedBy: "resux",
        note: "Generated placeholder. Updated by `resux dev` or `resux build`.",
        handlers: [],
      }, null, 2)}\n`,
    },
    {
      file: path.join(appRoot, ".nitro", "types", "nitro.d.ts"),
      contents: GENERATED_DTS_PLACEHOLDER,
    },
  ];
}

function toAppRelativePath(appRoot: string, targetPath: string): string {
  const relativePath = path.relative(appRoot, targetPath);
  return normalizePath(relativePath || ".");
}

async function ensureGeneratedDirectories(
  appRoot: string,
  outDir: string,
  options: { debug: boolean } = { debug: false },
): Promise<GeneratedDirectoryBootstrapResult> {
  const created: string[] = [];
  const missingBeforeCreation: string[] = [];
  const generatedDirs = generatedDirectoryPaths(appRoot, outDir);
  const topLevelDirs = new Set(generatedRootPaths(appRoot, outDir).map((entry) => path.resolve(entry)));

  for (const dir of generatedDirs) {
    const absoluteDir = path.resolve(dir);
    const alreadyExists = await exists(absoluteDir);
    const displayPath = toAppRelativePath(appRoot, absoluteDir);
    if (!alreadyExists) {
      missingBeforeCreation.push(displayPath);
      created.push(displayPath);
    }
    await mkdir(absoluteDir, { recursive: true });
    // After the mkdir, not before it: a debug line that says the directory was created when the call below can still
    // fail is the same premature completion claim as the build's, only quieter.
    if (!alreadyExists && options.debug && topLevelDirs.has(absoluteDir)) {
      console.log(`[resux] Created generated directory: ${displayPath}`);
    }
  }

  return { created, missingBeforeCreation };
}

async function ensureGeneratedPlaceholders(
  appRoot: string,
  outDir: string,
): Promise<{ created: string[] }> {
  const created: string[] = [];
  const placeholders = generatedPlaceholderFiles(appRoot, outDir);

  for (const placeholder of placeholders) {
    if (await exists(placeholder.file)) {
      continue;
    }
    await mkdir(path.dirname(placeholder.file), { recursive: true });
    await writeFile(placeholder.file, placeholder.contents, "utf8");
    created.push(toAppRelativePath(appRoot, placeholder.file));
  }

  return { created };
}

function missingGitignoreEntries(source: string): string[] {
  const lines = source
    .split(/\r?\n/g)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && !entry.startsWith("#"));
  const existing = new Set(lines);
  return REQUIRED_GITIGNORE_ENTRIES.filter((entry) => !existing.has(entry));
}

const RESUX_CONFIG_FILE_NAMES = ["resux.config.ts", "resux.config.mjs", "resux.config.js"];

interface ResuxProjectMarkers {
  packageJsonPresent: boolean;
  /** The parse error, when package.json is there but is not JSON. Reported in its own words, not as a missing dependency. */
  packageJsonError: string | null;
  declaresResuxjs: boolean;
  /** resuxjs resolves from this directory, whichever package.json declares it: a workspace root can hoist it. */
  resolvesResuxjs: boolean;
  configFile: string | null;
  hasBuiltOutput: boolean;
}

/**
 * What makes a directory a Resux project, read from the directory itself: resuxjs declared here or resolvable from here,
 * the config file the scaffolder writes, or build output a Resux build already wrote. A directory with none of the four
 * is not a Resux app whatever it happens to contain: a package.json and a pages/index.vue are what any folder looks
 * like, and they used to be enough for a build to write a whole scaffold into it.
 */
async function inspectResuxProject(appRoot: string): Promise<ResuxProjectMarkers> {
  const packageFile = path.join(appRoot, "package.json");
  const packageJsonPresent = await exists(packageFile);
  let packageJsonError: string | null = null;
  let declaresResuxjs = false;
  if (packageJsonPresent) {
    try {
      const manifest = JSON.parse(await readFile(packageFile, "utf8")) as Record<string, unknown>;
      declaresResuxjs = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
        .some((field) => {
          const declared = manifest[field];
          return typeof declared === "object" && declared !== null
            && typeof (declared as Record<string, unknown>).resuxjs === "string";
        });
    } catch (error) {
      // A package.json that does not parse is a different answer from one that does not declare resuxjs, and the
      // command that stops here has to say which: the parse error names the line.
      packageJsonError = error instanceof Error ? error.message : String(error);
    }
  }
  let resolvesResuxjs = false;
  if (packageJsonPresent && packageJsonError === null) {
    try {
      createRequire(packageFile).resolve("resuxjs/package.json");
      resolvesResuxjs = true;
    } catch {
      resolvesResuxjs = false;
    }
  }
  const configFile = await firstExistingPath(RESUX_CONFIG_FILE_NAMES.map((name) => path.join(appRoot, name)));
  const hasBuiltOutput = await exists(path.join(appRoot, ".resux"));
  return { packageJsonPresent, packageJsonError, declaresResuxjs, resolvesResuxjs, configFile, hasBuiltOutput };
}

/**
 * Refuses, before anything is written, when the directory the command was pointed at is not a Resux project.
 *
 * The check command already tells a reader that a project needs resuxjs in package.json and a Resux config file; this
 * makes every writing command apply that same rule before the first byte lands. The message names each marker that is
 * missing rather than only the first, so a reader sees the whole shape of what is not there.
 */
async function assertResuxProject(command: string, appRoot: string): Promise<void> {
  const project = await inspectResuxProject(appRoot);
  if (project.packageJsonError !== null) {
    throw new ResuxCliError(
      `package.json in ${appRoot} could not be read: ${project.packageJsonError}`,
      { hint: "Fix the JSON and run the command again." },
    );
  }
  // A directory can carry a config and a pages tree and still not be an app root: without a package.json nothing here
  // is installed, and the dev server used to spend forever self-hosting fonts and never answer a request. Say it in one
  // sentence instead of looping.
  if (!project.packageJsonPresent) {
    throw new ResuxCliError(
      `resux ${command} runs inside a Resux project, and ${appRoot} has no package.json.\n`
      + "Nothing was written.",
      {
        hint: "Run the command from your app's directory, or create a new app with \"npm create resuxjs@latest\".",
      },
    );
  }
  if (project.declaresResuxjs || project.resolvesResuxjs || project.configFile !== null || project.hasBuiltOutput) {
    return;
  }
  const missing: string[] = [];
  if (!project.packageJsonPresent) {
    missing.push("there is no package.json");
  } else {
    missing.push('package.json does not list "resuxjs" in its dependencies, and resuxjs cannot be resolved from here');
  }
  missing.push("there is no resux.config.ts, resux.config.mjs or resux.config.js");
  missing.push("there is no .resux build output, so no Resux build has run here");
  throw new ResuxCliError(
    `resux ${command} runs inside a Resux project, and ${appRoot} is not one:\n`
    + `${missing.map((line) => `  - ${line}`).join("\n")}\n`
    + "Nothing was written.",
    {
      hint: "Run \"resux check\" to see what this directory is missing, or create a new app with "
        + "\"npm create resuxjs@latest\".",
    },
  );
}

/**
 * A project that declares resuxjs but cannot resolve it is a half-finished install: the generated nitro.config.ts
 * imports resuxjs/nitro-config, and Nitro's loader reports the miss as a resolver stack trace. Naming it before Nitro
 * starts says which package is missing and which command installs it.
 */
export async function assertFrameworkInstalled(appRoot: string): Promise<void> {
  const project = await inspectResuxProject(appRoot);
  if (!project.declaresResuxjs || project.resolvesResuxjs) {
    return;
  }
  throw new ResuxCliError(
    `package.json in ${appRoot} lists resuxjs, but the package cannot be found from there, so the Nitro config this `
    + "build writes cannot import it.",
    { hint: `Run "npm install" in ${appRoot} and run the command again.` },
  );
}

/**
 * Whether this process is a CI run. The conventional CI variable is set to something truthy by every provider that
 * matters, and to "false" or "0" by a few tools that unset it by hand.
 */
function isCiEnvironment(env: NodeJS.ProcessEnv): boolean {
  const value = (env.CI ?? "").trim().toLowerCase();
  return value !== "" && value !== "0" && value !== "false";
}

/**
 * What `check` says about the deployment signing secret, before a build enforces it.
 *
 * A deployment build needs RESUX_HALAL_REPORT_SIGNING_SECRET, and the artifact needs the same value again when it
 * starts; a stranger met that as a red build and then as a red start on an artifact that had worked minutes earlier.
 * Quiet on a CI run, where the secret belongs to the CI secret store and the build fails with the guard's own message
 * naming it. Exported with the deploy resolver injectable so the outcomes - quiet, a warning, and a deploy target that
 * cannot be resolved at all - are pinned by a test rather than by reading.
 */
export async function deploymentSecretWarnings(
  appRoot: string,
  outDir: string,
  env: NodeJS.ProcessEnv,
  resolve: typeof resolveDeployment = resolveDeployment,
): Promise<string[]> {
  if (isCiEnvironment(env)) {
    return [];
  }
  let deployment: Awaited<ReturnType<typeof resolveDeployment>>;
  try {
    deployment = await resolve(appRoot, outDir, env);
  } catch (error) {
    // A target that cannot be resolved is worth saying out loud: silence here would look like "nothing to check".
    return [
      "Could not resolve this project's deploy target to check the Halal report signing secret: "
      + `${error instanceof Error ? error.message : String(error)}`,
    ];
  }
  if (!deployment.isProductionDeployment) {
    return [];
  }
  const secret = (env.RESUX_HALAL_REPORT_SIGNING_SECRET ?? "").trim();
  if (!secret) {
    return [
      `This project deploys to ${deployment.target} (${deployment.reason}), so "resux build" needs `
      + "RESUX_HALAL_REPORT_SIGNING_SECRET (at least 32 characters), and the built artifact needs the same value "
      + "in its environment when it starts. Set it in .env or the environment for both, or the build fails and a "
      + "build that did run is refused at start.",
    ];
  }
  if (secret.length < 32) {
    return [
      `RESUX_HALAL_REPORT_SIGNING_SECRET is ${secret.length} characters. A deployment build needs at least 32, and `
      + "the built artifact needs the same value when it starts.",
    ];
  }
  return [];
}

async function checkProject(appRoot: string, outDir: string, options: ResuxCheckOptions = {}): Promise<ResuxCheckReport> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const details: Record<string, unknown> = {};
  const safeFilesResult = await ensureSafeProjectFiles(appRoot, { fix: options.fix === true });
  if (safeFilesResult.created.length > 0) {
    details.createdSafeFiles = safeFilesResult.created;
  }
  if (safeFilesResult.updated.length > 0) {
    details.updatedSafeFiles = safeFilesResult.updated;
  }
  for (const missing of safeFilesResult.missing) {
    warnings.push(`Missing required safe file: ${missing}. Run "resux check --fix" to scaffold it.`);
  }
  const generatedDirs = generatedDirectoryPaths(appRoot, outDir);
  const missingGenerated: string[] = [];
  for (const directory of generatedDirs) {
    if (!(await exists(directory))) {
      missingGenerated.push(toAppRelativePath(appRoot, directory));
    }
  }
  if (missingGenerated.length > 0) {
    details.missingGeneratedDirs = missingGenerated;
    if (options.fix) {
      for (const directory of missingGenerated) {
        console.log(`[resux check] Missing generated directory: ${directory}`);
      }
      const ensured = await ensureGeneratedDirectories(appRoot, outDir, { debug: false });
      for (const createdDir of ensured.created) {
        console.log(`[resux check] Created: ${createdDir}`);
      }
      details.createdGeneratedDirs = ensured.created;
      const placeholderResult = await ensureGeneratedPlaceholders(appRoot, outDir);
      if (placeholderResult.created.length > 0) {
        details.createdGeneratedPlaceholders = placeholderResult.created;
      }
      await ensureNitroBuildFiles(appRoot);
    } else {
      for (const directory of missingGenerated) {
        warnings.push(`Missing generated directory: ${directory}. Run "resux check --fix" or "resux prepare".`);
      }
    }
  } else if (options.fix) {
    const placeholderResult = await ensureGeneratedPlaceholders(appRoot, outDir);
    if (placeholderResult.created.length > 0) {
      details.createdGeneratedPlaceholders = placeholderResult.created;
    }
    await ensureNitroBuildFiles(appRoot);
  }

  const packageFile = path.join(appRoot, "package.json");
  if (!(await exists(packageFile))) {
    errors.push("Missing package.json.");
  }

  const configFile = await firstExistingPath([
    path.join(appRoot, "resux.config.ts"),
    path.join(appRoot, "resux.config.mjs"),
    path.join(appRoot, "resux.config.js"),
  ]);
  if (!configFile) {
    if (options.fix) {
      const generatedConfig = path.join(appRoot, "resux.config.ts");
      await writeFile(generatedConfig, `export default defineResuxConfig({\n  runtimeConfig: {\n    public: {\n      appName: "Resux App"\n    }\n  }\n})\n`, "utf8");
      details.configFile = path.relative(appRoot, generatedConfig);
      warnings.push("Created minimal resux.config.ts.");
    } else {
      errors.push("Missing Resux config file (resux.config.ts/mjs/js).");
    }
  } else {
    details.configFile = path.relative(appRoot, configFile);
  }

  const tsconfigFile = path.join(appRoot, "tsconfig.json");
  if (!(await exists(tsconfigFile))) {
    if (options.fix) {
      await writeFile(
        tsconfigFile,
        `{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "ESNext",\n    "moduleResolution": "Bundler",\n    "strict": true,\n    "types": ["node", "resuxjs/globals"]\n  },\n  "include": ["**/*.ts", "**/*.tsx", "**/*.vue", "types/**/*.d.ts", "env.d.ts"]\n}\n`,
        "utf8",
      );
      details.tsconfigFile = path.relative(appRoot, tsconfigFile);
      warnings.push("Created minimal tsconfig.json.");
    } else {
      warnings.push("Missing tsconfig.json. Run \"resux check --fix\" or scaffold it during project creation.");
    }
  } else {
    details.tsconfigFile = path.relative(appRoot, tsconfigFile);
  }

  if (!(await exists(path.join(appRoot, "nitro.config.ts")))) {
    if (options.fix) {
      await ensureNitroBuildFiles(appRoot);
      warnings.push("Created missing nitro.config.ts.");
    } else {
      warnings.push("Missing nitro.config.ts. Run \"resux check --fix\" to scaffold it.");
    }
  }
  if (!(await exists(path.join(appRoot, ".resux-nitro", "handler.ts")))) {
    if (options.fix) {
      await ensureNitroBuildFiles(appRoot);
      warnings.push("Created missing .resux-nitro/handler.ts.");
    } else {
      warnings.push("Missing .resux-nitro/handler.ts. Run \"resux check --fix\" to scaffold it.");
    }
  }

  if (!(await exists(path.join(appRoot, "app.vue")))) {
    warnings.push("Missing app.vue (Resux will still run but starter conventions expect it).");
  }
  if (!(await exists(path.join(appRoot, "pages")))) {
    errors.push("Missing pages/ directory.");
  }
  if (!(await exists(path.join(appRoot, "layouts")))) {
    warnings.push("Missing layouts/ directory.");
  }

  let packageJson: {
    scripts?: Record<string, string>;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } | null = null;
  if (await exists(packageFile)) {
    try {
      packageJson = JSON.parse(await readFile(packageFile, "utf8")) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
    } catch (error) {
      errors.push(`Invalid package.json: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  if (packageJson) {
    const requiredScripts = ["prepare", "dev", "build", "preview", "start", "inspect"];
    const scripts = packageJson.scripts ?? {};
    for (const scriptName of requiredScripts) {
      if (!scripts[scriptName]) {
        warnings.push(`Recommended npm script "${scriptName}" is missing.`);
      }
    }
    const deps = { ...(packageJson.dependencies ?? {}), ...(packageJson.devDependencies ?? {}) };
    if (!deps.resuxjs) {
      errors.push("Dependency \"resuxjs\" is missing from package.json.");
    }
    details.dependencies = Object.keys(deps).sort(compareStrings);
  }

  const builtManifestFile = path.join(outDir, "manifest.json");
  const buildManifestFile = path.join(outDir, "manifest", "build-manifest.json");
  const hasBuiltOutput = await exists(builtManifestFile);
  details.hasBuiltOutput = hasBuiltOutput;
  if (hasBuiltOutput) {
    if (!(await exists(path.join(outDir, "server", "manifest.mjs")))) {
      errors.push("Built output is missing .resux/server/manifest.mjs.");
    }
    if (!(await exists(buildManifestFile))) {
      warnings.push("Built output is missing .resux/manifest/build-manifest.json.");
    }
    if (!(await exists(path.join(outDir, "client", "runtime-client.mjs")))) {
      errors.push("Built output is missing .resux/client/runtime-client.mjs.");
    }
    if (!(await exists(path.join(outDir, "client", "client-enhancements.mjs")))) {
      errors.push("Built output is missing .resux/client/client-enhancements.mjs.");
    }
    if (!(await exists(path.join(appRoot, ".output", "server", "index.mjs")))) {
      warnings.push("Nitro output .output/server/index.mjs is missing. Run \"resux build\".");
    }
    if (!(await exists(path.join(appRoot, ".output", "public", "__resux", "runtime-client.mjs")))) {
      warnings.push("Nitro public asset .output/public/__resux/runtime-client.mjs is missing.");
    }
    if (!(await exists(path.join(appRoot, ".output", "public", "__resux", "client-enhancements.mjs")))) {
      warnings.push("Nitro public asset .output/public/__resux/client-enhancements.mjs is missing.");
    }
  } else {
    warnings.push("No .resux build output found yet. Run \"resux build\" to validate generated artifacts.");
  }

  if (configFile) {
    try {
      const configSource = await readFile(configFile, "utf8");
      if (/packages\s*:\s*\{[\s\S]*clientOnly\s*:/m.test(configSource) && packageJson) {
        const deps = { ...(packageJson.dependencies ?? {}), ...(packageJson.devDependencies ?? {}) };
        const matches = [...configSource.matchAll(/clientOnly\s*:\s*\[([^\]]*)\]/g)];
        for (const match of matches) {
          const values = match[1]
            .split(",")
            .map((entry) => entry.replace(/["'`\s]/g, ""))
            .filter(Boolean);
          for (const pkg of values) {
            if (!deps[pkg]) {
              warnings.push(`packages.clientOnly references "${pkg}" but it is not installed.`);
            }
          }
        }
      }
    } catch {
      // ignore
    }
  }

  warnings.push(...await deploymentSecretWarnings(appRoot, outDir, process.env));

  return {
    ok: errors.length === 0,
    appRoot,
    outDir,
    errors,
    warnings,
    details,
  };
}

async function ensureSafeProjectFiles(
  appRoot: string,
  options: { fix: boolean },
): Promise<{ created: string[]; updated: string[]; missing: string[] }> {
  const created: string[] = [];
  const updated: string[] = [];
  const missing: string[] = [];
  const pagesDir = path.join(appRoot, "pages");
  const hasPagesDir = await exists(pagesDir);
  const gitignorePath = path.join(appRoot, ".gitignore");
  if (await exists(gitignorePath)) {
    const gitignoreSource = await readFile(gitignorePath, "utf8");
    const entriesToAdd = missingGitignoreEntries(gitignoreSource);
    if (entriesToAdd.length > 0) {
      if (!options.fix) {
        missing.push(`.gitignore entries: ${entriesToAdd.join(", ")}`);
      } else {
        const newline = gitignoreSource.includes("\r\n") ? "\r\n" : "\n";
        const suffix = gitignoreSource.endsWith("\n") || gitignoreSource.length === 0 ? "" : newline;
        const appendedSource = `${gitignoreSource}${suffix}${entriesToAdd.join(newline)}${newline}`;
        await writeFile(gitignorePath, appendedSource, "utf8");
        updated.push(".gitignore");
      }
    }
  }

  const safeFiles: Array<{ path: string; contents: string; condition?: boolean }> = [
    {
      path: ".gitignore",
      contents: `${REQUIRED_GITIGNORE_ENTRIES.join("\n")}\n`,
    },
    {
      path: ".npmrc",
      contents: "engine-strict=true\n",
    },
    {
      path: ".env.example",
      contents: "# Example runtime variables\nAPP_ORIGIN=http://localhost:3000\n",
    },
    {
      path: "types/app.d.ts",
      contents: 'import "resuxjs/globals";\n\nexport {};\n',
    },
    {
      path: "env.d.ts",
      contents: '/// <reference types="resuxjs/globals" />\n/// <reference path="./.resux/types/imports.d.ts" />\n',
    },
    {
      path: "assets/css/main.css",
      contents: "body { margin: 0; font-family: \"Segoe UI\", system-ui, sans-serif; }\n",
    },
    {
      path: "public/favicon.svg",
      contents: RESUX_PLACEHOLDER_SVG,
    },
    {
      path: "app.vue",
      contents: `<template>
  <ResuxLayout>
    <ResuxPage />
  </ResuxLayout>
</template>
`,
      condition: hasPagesDir,
    },
  ];

  for (const file of safeFiles) {
    if (file.condition === false) {
      continue;
    }
    const absoluteFile = path.join(appRoot, file.path);
    if (await exists(absoluteFile)) {
      continue;
    }
    if (!options.fix) {
      missing.push(file.path);
      continue;
    }
    await mkdir(path.dirname(absoluteFile), { recursive: true });
    await writeFile(absoluteFile, file.contents, "utf8");
    created.push(file.path);
  }

  return { created, updated, missing };
}

export async function generateDeploymentFiles(
  appRoot: string,
  preset: DeployPreset,
  force: boolean,
): Promise<void> {
  await assertDirectory(appRoot);

  if (force) {
    await warnNitroConfigKeysNotOwned(appRoot);
  }

  const files = [
    {
      relativePath: "DEPLOYMENT.md",
      contents: createDeploymentGuide(),
    },
    ...(preset === "nitro"
      ? [
          {
            relativePath: "nitro.config.ts",
            contents: createNitroConfig(
              await resolveConfiguredCompatibilityDate(appRoot),
              DEFAULT_PERFORMANCE_HEADERS,
              await resolveConfiguredPrerenderRoutes(appRoot),
            ),
          },
          {
            relativePath: ".resux-nitro/handler.ts",
            contents: createNitroHandler(),
          },
          {
            relativePath: NITRO_HALAL_GUARD_PLUGIN_FILE,
            contents: createNitroHalalGuardPlugin(),
          },
        ]
      : []),
    ...(preset === "docker"
      ? [
          {
            relativePath: "Dockerfile",
            contents: createDockerfile(),
          },
          {
            relativePath: ".dockerignore",
            contents: createDockerignore(),
          },
        ]
      : []),
  ];
  const written: string[] = [];
  const unchanged: string[] = [];

  for (const file of files) {
    const absolute = path.join(appRoot, file.relativePath);
    // writeDeploymentFile leaves a file that already matches the preset untouched, so the report has to separate the
    // files this run wrote from the ones it found correct. A second deploy run is how a read-only root deploys, and it
    // used to be told it had generated every file it had just skipped.
    if ((await exists(absolute)) && (await fileContents(absolute)) === file.contents) {
      unchanged.push(file.relativePath);
      continue;
    }

    written.push(
      await writeDeploymentFile(
        appRoot,
        file.relativePath,
        file.contents,
        force,
      ),
    );
  }

  if (written.length > 0) {
    console.log(`Wrote Resux ${preset} deployment file(s):`);
    for (const file of written) {
      console.log(`  ${file}`);
    }
  }
  if (unchanged.length > 0) {
    console.log(`Already up to date, nothing written: ${unchanged.join(", ")}`);
  }
}

async function ensureEnvDtsTypeReferences(appRoot: string, outDir: string): Promise<void> {
  const envPath = path.join(appRoot, "env.d.ts");
  const globalsReference = '/// <reference types="resuxjs/globals" />';
  const outDirRelative = path.relative(appRoot, outDir).split(path.sep).join("/");
  const importsReference = `/// <reference path="./${outDirRelative}/types/imports.d.ts" />`;
  let content = "";
  try {
    content = await readFile(envPath, "utf8");
  } catch {
    // env.d.ts does not exist yet; create it below.
  }
  const missing: string[] = [];
  if (!/^\s*\/\/\/\s*<reference\s+types="resuxjs\/globals"/m.test(content)) {
    missing.push(globalsReference);
  }
  if (!new RegExp(`^\\s*///\\s*<reference\\s+path="[^"]*${outDirRelative.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/types/imports\\.d\\.ts"`, "m").test(content)) {
    missing.push(importsReference);
  }
  if (missing.length === 0) {
    return;
  }
  const next = content
    ? `${content.trimEnd()}\n${missing.join("\n")}\n`
    : `${missing.join("\n")}\n`;
  await writeFile(envPath, next, "utf8");
}

const RESUX_NODE_MODULES_SEGMENT = /(?:^|[\\/])node_modules(?:[\\/]|$)/;

export type FrameworkInstallShape = {
  /** Real path of the framework package this app resolves. */
  packageRoot: string;
  /**
   * True when that path sits outside a node_modules directory. Nitro's node-externals plugin externalizes a bare
   * import only when the resolved path parses to a package inside node_modules, so anything else gets bundled into
   * the server output.
   */
  outsideNodeModules: boolean;
};

/**
 * A symlinked or npm-linked framework resolves to its own checkout, which is not inside node_modules. Nitro then
 * bundles the framework runtime into the server build instead of importing it: the build gets slow and memory-hungry,
 * and on a small machine it is killed outright. Resolving is the only way to tell, because package.json looks the
 * same in both shapes.
 */
export function resolveFrameworkInstallShape(appRoot: string): FrameworkInstallShape | null {
  let resolved: string;
  try {
    resolved = createRequire(path.join(appRoot, "package.json")).resolve("resuxjs/package.json");
  } catch {
    // Not resolvable from the app root at all: the app does not depend on resuxjs, or a linker this resolver cannot
    // follow from here. There is no path to report, so say nothing. A framework checkout building its own app
    // resolves through package self-reference to the checkout root, which is outside node_modules, and warns.
    return null;
  }
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    return null;
  }
  const packageRoot = path.dirname(real);
  return { packageRoot, outsideNodeModules: !RESUX_NODE_MODULES_SEGMENT.test(packageRoot) };
}

export function formatFrameworkSymlinkWarning(shape: FrameworkInstallShape): string {
  return `[resux] Warning: resuxjs resolves to ${shape.packageRoot}, which is outside a node_modules directory. Nitro bundles the framework runtime into the server build instead of importing it; that is slow and can run out of memory. Install a local checkout with "npm install --install-links <path>" or "npm pack" plus a tarball install; npm link and hand-made symlinks are not supported.`;
}

// A warning, not a failure: on a machine with room the inlined build may still finish, it is just much larger.
// Every command that runs the Nitro build or serves its output calls this: dev, build, preview and start.
function warnOnSymlinkedFramework(appRoot: string): void {
  const shape = resolveFrameworkInstallShape(appRoot);
  if (!shape?.outsideNodeModules) {
    return;
  }
  console.warn(formatFrameworkSymlinkWarning(shape));
}

// `updatePrerender` rewrites the prerender block of nitro.config.ts for the static target. That needs the deploy target
// and route manifest of THIS build, so only call it after the compiler has run. Before that, `.resux` still holds the
// previous build's config and routes, and a stale `static` would rewrite the file after the user switched away from it.
async function ensureNitroBuildFiles(appRoot: string, options: { updatePrerender?: boolean } = {}): Promise<void> {
  const nitroConfigFile = path.join(appRoot, "nitro.config.ts");
  if (!(await exists(nitroConfigFile))) {
    await writeDeploymentFile(
      appRoot,
      "nitro.config.ts",
      createNitroConfig(
        await resolveConfiguredCompatibilityDate(appRoot),
        await resolveConfiguredPerformanceHeaders(appRoot),
      ),
      false,
    );
  } else {
    await upgradeNitroConfigForResux(nitroConfigFile);
  }

  const nitroHandlerFile = path.join(appRoot, ".resux-nitro", "handler.ts");
  if (!(await exists(nitroHandlerFile))) {
    await writeDeploymentFile(
      appRoot,
      ".resux-nitro/handler.ts",
      createNitroHandler(),
      false,
    );
  } else {
    await upgradeLegacyNitroHandler(nitroHandlerFile, createNitroHandler());
  }
  // Framework-owned: checks the Halal report when the production server boots, not on the first request.
  await writeDeploymentFile(appRoot, NITRO_HALAL_GUARD_PLUGIN_FILE, createNitroHalalGuardPlugin(), true);
  // Framework-owned: answers ranged requests for public files, which nitro serves whole.
  await writeDeploymentFile(appRoot, NITRO_PUBLIC_RANGE_PLUGIN_FILE, createNitroPublicRangePlugin(), true);

  const resolvedBuildDir = normalizeResuxGeneratedPath(await resolveConfiguredBuildDir(appRoot));
  const outDir = path.resolve(appRoot, resolvedBuildDir);
  if (options.updatePrerender) {
    await updateNitroConfigPrerenderRoutes(appRoot, outDir);
  }
}

/**
 * A route written by hand in prerender.routes is requested exactly as written. With an i18n strategy that puts the
 * locale in the path ("prefix"), "/" and "/about" are not pages any more ("/en", "/en/about" are), so Nitro prerendered
 * nothing for them and nothing said so.
 *
 * One line per route, and each line says which route and why it matched nothing: either the pages that exist carry a
 * locale prefix, or nothing answers that path at all. A warning that only says "no page answers" leaves the reader to
 * work out which of the two it is, which is the same silence with more words.
 */
function warnOnPrerenderRoutesWithNoPage(handMaintained: string[], pagePaths: string[]): void {
  if (pagePaths.length === 0) {
    return;
  }
  const known = new Set(pagePaths.map((route) => route.replace(/\/$/, "") || "/"));
  const missing = handMaintained.filter((route) => {
    if (route.startsWith("/__resux/") || route.startsWith("/_") || /\.[a-z0-9]+$/i.test(route)) return false;
    return !known.has(route.replace(/\/$/, "") || "/");
  });
  if (missing.length === 0) {
    return;
  }
  const quoted = (routes: string[], limit = 4): string =>
    [...new Set(routes)].slice(0, limit).map((route) => `"${route}"`).join(", ");
  const lines = missing.map((route) => {
    const tail = route === "/" ? "" : route;
    const localized = pagePaths.filter((page) =>
      page === route || (tail !== "" ? page.endsWith(tail) : /^\/[a-z]{2}(?:-[A-Za-z]+)?$/.test(page)));
    if (localized.length) {
      return `  - "${route}": the pages are ${quoted(localized)}. They carry a locale prefix, and this route is only `
        + "reachable as one of those, so list the localized path here instead.";
    }
    return `  - "${route}": no page answers this path. The pages this build has are `
      + `${quoted(pagePaths, 6) || "none"}; list one of those instead.`;
  });
  console.warn(
    `[resux] Warning: nitro.config.ts prerender.routes lists ${missing.length} `
    + `route${missing.length === 1 ? "" : "s"} that no page answers, so nothing is prerendered for `
    + `${missing.length === 1 ? "it" : "them"}:\n${lines.join("\n")}`,
  );
}

async function updateNitroConfigPrerenderRoutes(appRoot: string, outDir: string): Promise<void> {
  const configFile = path.join(appRoot, "nitro.config.ts");
  if (!(await exists(configFile))) {
    return;
  }
  const deployConfig = await loadResuxDeployConfig(appRoot, outDir);
  const isStatic = deployConfig.target === "static";

  let source = await readFile(configFile, "utf8").catch(() => "");
  if (!source) return;

  const manifest = await readJsonRecord(path.join(outDir, "manifest.json"));
  const manifestRoutes = manifest && Array.isArray(manifest.routes) ? manifest.routes : [];
  const manifestRoutePaths: string[] = manifestRoutes
    .map((route) => (route && typeof route.path === "string" ? route.path : null))
    .filter((route): route is string => route !== null);

  // What the framework wrote last time, so this build can tell its own entries from the project's. Without it a
  // static build left its routes behind for every later build: measured on 1.15.0, a project built once as static and
  // then built for node still prerendered four routes, because the block it had rewritten was never taken back.
  const previous = readPrerenderMarker(source);
  // Routes the project maintains by hand stay in the file: the generated ones are added, never substituted.
  const existingRoutes = /prerender\s*:\s*\{[\s\S]*?routes\s*:\s*\[([\s\S]*?)\]/.exec(source)?.[1] ?? "";
  const handMaintained = [...existingRoutes.matchAll(/["'`]([^"'`]+)["'`]/g)]
    .map((match) => match[1]!.trim())
    .filter(Boolean)
    .filter((route) => !previous.routes.includes(route));
  // Named for every target, not only for the static one. A hand-written route is requested exactly as written wherever
  // the prerender runs: a static preset on a host that is not `deploy.target: "static"` prerenders it too, and a route
  // that answers no page prerenders nothing there either. Gating this behind the target is how the warning came to
  // print nothing in the build it was written for.
  warnOnPrerenderRoutesWithNoPage(handMaintained, manifestRoutePaths);

  if (!isStatic) {
    // Nothing of ours is in the file, so nothing of the project's is touched.
    if (!previous.marker) {
      return;
    }
    const restored = rewritePrerenderBlock(source, {
      routes: handMaintained,
      crawlLinks: previous.crawlLinks ? "false" : null,
      marker: null,
    });
    if (restored !== source) {
      await writeFile(configFile, restored, "utf8");
      console.log(
        `Removed ${previous.routes.length} prerender route${previous.routes.length === 1 ? "" : "s"} the static target had generated.`,
      );
    }
    return;
  }

  // Prerendered HTML has to tell the browser it came from a static host. The client then asks for
  // /__resux/route/payloads/<route>.json, which the build prerenders; without this flag it asks for
  // /__resux/route?path=<route>, which only a Node server answers, so every link click on a static
  // deployment stalls on a 404 and the page never changes.
  process.env.RESUX_STATIC = "true";

  let prerenderRoutes: string[] = [];
  for (const route of manifestRoutes) {
    if (!route || typeof route.path !== "string") continue;
    if (!route.params || route.params.length === 0) {
      const rpath = route.path;
      prerenderRoutes.push(rpath);
      if (rpath === "/") {
        prerenderRoutes.push("/__resux/route/payloads/index.json");
      } else {
        prerenderRoutes.push("/__resux/route/payloads" + rpath.replace(/\/$/, "") + ".json");
      }
    }
  }

  const mergedRoutes = [...handMaintained.filter((route) => !prerenderRoutes.includes(route)), ...prerenderRoutes];
  prerenderRoutes = mergedRoutes;

  const generated = prerenderRoutes.filter((route) => !handMaintained.includes(route));
  const updated = rewritePrerenderBlock(source, {
    routes: prerenderRoutes,
    crawlLinks: "true",
    marker: { routes: generated, crawlLinks: true },
  });

  if (updated !== source) {
    await writeFile(configFile, updated, "utf8");
    console.log(`Updated nitro.config.ts with ${prerenderRoutes.length} prerender routes for static target.`);
  }
}

/**
 * The record of what the framework generated, written as a comment it owns.
 *
 * The routes themselves are plain strings, so after a build nothing in the file says which of them the framework wrote
 * and which the project did. The marker answers that, and only the routes it lists are ever removed again.
 */
interface PrerenderMarker {
  marker: boolean;
  routes: string[];
  crawlLinks: boolean;
}

function readPrerenderMarker(source: string): PrerenderMarker {
  // No braces in the marker: the prerender block is rewritten by patterns that stop at the first closing brace, and a
  // JSON object in a comment would end those matches early.
  const match = /\/\/\s*resux:generated-prerender\s+crawlLinks=(true|false)\s+routes=(\[[^\n]*\])/.exec(source);
  if (!match) {
    return { marker: false, routes: [], crawlLinks: false };
  }
  try {
    const parsed = JSON.parse(match[2] ?? "[]") as unknown;
    return {
      marker: true,
      routes: Array.isArray(parsed) ? parsed.filter((route): route is string => typeof route === "string") : [],
      crawlLinks: match[1] === "true",
    };
  } catch {
    return { marker: false, routes: [], crawlLinks: false };
  }
}

function formatPrerenderMarker(marker: { routes: string[]; crawlLinks: boolean }): string {
  return `// resux:generated-prerender crawlLinks=${marker.crawlLinks ? "true" : "false"} routes=${JSON.stringify(marker.routes)}`;
}

/**
 * Rewrites the prerender block's routes (and crawlLinks, when asked) in place, leaving every other key the project put
 * there alone. A block that does not exist yet is added to the config call.
 */
function rewritePrerenderBlock(
  source: string,
  options: { routes: string[]; crawlLinks: "true" | "false" | null; marker: { routes: string[]; crawlLinks: boolean } | null },
): string {
  const markerLine = options.marker ? `    ${formatPrerenderMarker(options.marker)}\n` : "";
  const routesLine = `routes: ${JSON.stringify(options.routes, null, 2)}`;
  const blockRegex = /prerender\s*:\s*\{[\s\S]*?\n(\s*)\}/m;
  const match = blockRegex.exec(source);

  if (!match) {
    const block = `prerender: {\n    crawlLinks: ${options.crawlLinks ?? "false"},\n${markerLine}    ${routesLine}\n  }`;
    return source.replace(
      /export\s+default\s+defineNitroConfig\s*\(\s*\{/,
      `export default defineNitroConfig({\n  ${block},`,
    );
  }

  let block = match[0];
  // The marker the framework wrote last time goes before it writes the new one.
  block = block.replace(/\s*\/\/\s*resux:generated-prerender[^\n]*/, "");
  block = /routes\s*:\s*\[/.test(block)
    ? block.replace(/routes\s*:\s*\[[\s\S]*?\]/, routesLine)
    : block.replace(/\n(\s*)\}/, `\n    ${routesLine}\n$1}`);
  if (options.crawlLinks !== null) {
    block = block.replace(/crawlLinks\s*:\s*(?:true|false)/, `crawlLinks: ${options.crawlLinks}`);
  }
  if (markerLine) {
    block = block.replace(/routes\s*:/, `${markerLine}    routes:`);
  }
  return source.replace(match[0], block);
}

const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

const MEDIA_CACHE_OFF_VALUES = new Set(["false", "0", "off", "no"]);

/**
 * The `cache-control` header for a media response. A value the caller supplied explicitly is honoured: `false`, `0`,
 * `off` and `no` mean do not cache, a positive number or a duration sets the max-age. Absent keeps the path default.
 * The generated-image path parses the same values with parseImageCacheMaxAgeSeconds, so the two cannot drift.
 */
/**
 * The assetMaxAge the performance module was given, or null when the option was not set. A configured value applies to
 * every media response; without one, each case keeps its own default below.
 */
async function readConfiguredMediaAssetMaxAge(options: {
  outDir: string;
  dev?: boolean;
}): Promise<number | null> {
  try {
    const manifest = await importManifest(options.outDir, options.dev === true);
    const performanceModule = manifest.runtimeConfig?.public?.performanceModule;
    if (!performanceModule || typeof performanceModule !== "object" || Array.isArray(performanceModule)) {
      return null;
    }
    const moduleConfig = performanceModule as Record<string, unknown>;
    const configured = moduleConfig.assetMaxAgeConfigured === true;
    const maxAge = moduleConfig.assetMaxAge;
    return configured && typeof maxAge === "number" && Number.isFinite(maxAge) && maxAge >= 0
      ? Math.floor(maxAge)
      : null;
  } catch {
    return null;
  }
}

function resolveMediaCacheControlHeader(
  raw: string | null,
  transformed: boolean,
  assetMaxAge: number | null = null,
): string {
  const normalized = raw?.trim().toLowerCase();
  if (normalized) {
    if (MEDIA_CACHE_OFF_VALUES.has(normalized)) {
      return "no-store";
    }
    const seconds = parseImageCacheMaxAgeSeconds(normalized);
    if (seconds) {
      return `public, max-age=${seconds}`;
    }
  }
  if (assetMaxAge !== null) {
    return `public, max-age=${assetMaxAge}, immutable`;
  }
  return transformed ? IMMUTABLE_CACHE_CONTROL : "public, max-age=86400";
}

/**
 * The header a request asked for, or undefined when it asked for nothing. A cache hit answers this value exactly: the
 * request is the client's statement about how long it will keep the bytes, and the stored entry's remaining lifetime
 * says nothing about that. The stored metadata keeps its own expiry, so the file can be regenerated before the client's
 * max-age is up; the URL is keyed by the transform, so a regenerated file is the same transform.
 */
function resolveRequestedMediaCacheHeader(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  return resolveMediaCacheControlHeader(trimmed, true);
}

/**
 * Adds a long-cache route rule for a folder whose file names carry a content hash. Hashed names are the only
 * reason a year-long immutable cache is safe here, so the caller passes a folder that never holds unhashed files.
 */
const FIXED_NAME_MODULE_ROUTES = [
  "/__resux/handlers/**",
  "/__resux/plugins/**",
  "/__resux/middleware/**",
  "/__resux/vue-islands/**",
  "/__resux/runtime-client.mjs",
  "/__resux/client-enhancements.mjs",
] as const;

/**
 * These folders keep the same file names between builds, so a year-long immutable cache would let a returning
 * visitor run a previous deploy's component, plugin, middleware or island module. Rewrites the rule to no-store.
 */
function withNoStoreModuleRule(source: string, route: string): string {
  const escaped = route.replace(/[/.*]/g, (character) => `\\${character}`);
  const pattern = new RegExp(`("${escaped}"\\s*:\\s*\\{[^}]*"cache-control"\\s*:\\s*)"[^"]*"`);
  return source.replace(pattern, `$1"no-store"`);
}

function withImmutableAssetRule(source: string, route: string): string {
  if (source.includes(`"${route}"`)) return source;
  const rule = `    "${route}": { headers: { "cache-control": "${IMMUTABLE_CACHE_CONTROL}" } },`;
  if (source.includes('"/api/**":')) {
    return source.replace(/(\n[ \t]+)"\/api\/\*\*":[ \t]*\{/, `${rule}$1"/api/**": {`);
  }
  return source.replace(/routeRules\s*:\s*\{/, `routeRules: {\n${rule}`);
}

// Modules emit public files into `.resux/public`; Nitro only serves a directory listed in `publicAssets`, so the entry is
// added to configs written by older Resux versions as well. Idempotent: a config that already lists the directory is left alone.
function withResuxGeneratedPublicAssets(source: string): string {
  if (/dir:\s*["']\.resux\/public["']/.test(source)) {
    return source;
  }
  const clientEntry = /(\n\s*\{\s*\n\s*dir:\s*["']\.resux\/client["'])/;
  const entry = `
    {
      dir: ".resux/public",
      baseURL: "/",
      fallthrough: true
    },`;
  if (clientEntry.test(source)) {
    return source.replace(clientEntry, (match) => `${entry}${match}`);
  }
  const list = /publicAssets:\s*\[/;
  if (list.test(source)) {
    return source.replace(list, (match) => `${match}${entry}`);
  }
  const block = [
    "",
    "  publicAssets: [",
    "    {",
    '      dir: ".resux/public",',
    '      baseURL: "/",',
    "      fallthrough: true",
    "    }",
    "  ],",
  ].join("\n");
  const opened = /(export\s+default\s+(?:defineNitroConfig\s*\(\s*)?\{)/;
  if (opened.test(source)) {
    return source.replace(opened, (match) => `${match}${block}`);
  }
  return source;
}

// Modules register Nitro routes through the `nitro:handlers` hook. The entries are written into nitro.config.ts before
// the Nitro CLI runs, because that file is the only place Nitro reads route handlers from. Handler paths inside the app
// root become relative so the config stays portable.
// Modules register Nitro routes through the `nitro:handlers` hook. The entries are handed to Nitro as an inline config
// rather than written into the app's nitro.config.ts: a build that edits a file the project owns and commits leaves the
// tree dirty, which fails any CI step that checks for a clean tree after a build, and a generated block in a tracked
// file is a change the author has to review and keep. Handler paths inside the app root become relative so the entries
// read the same way the config would.
async function collectModuleHandlers(appRoot: string, buildOptions: BuildOptions): Promise<NitroHandlerContribution[]> {
  const handlers: NitroHandlerContribution[] = [];
  await buildOptions.hooks?.callHook("nitro:handlers", { handlers });
  if (handlers.length === 0) {
    return [];
  }
  const entries = handlers.map((entry) => {
    const relative = path.relative(appRoot, entry.handler);
    const inside = !relative.startsWith("..") && !path.isAbsolute(relative);
    return {
      ...entry,
      handler: inside ? `./${relative.split(path.sep).join("/")}` : entry.handler,
    };
  });
  assertUniqueModuleHandlers(entries);
  console.log(`Registered ${entries.length} module Nitro handler(s): ${entries.map((entry) => entry.route).join(", ")}`);
  return entries;
}

/**
 * The slice of Nitro's programmatic API this build uses. Written out here rather than imported: Nitro's own types bring
 * its global `$fetch` declaration into this program, which collides with the framework's, and the build only needs
 * these five calls.
 */
interface NitroInstance {
  close(): Promise<void>;
  options?: { handlers?: Array<{ route?: string }>; plugins?: unknown[]; prerender?: { routes?: unknown[] } };
}

interface NitroProgrammaticApi {
  createNitro(config: Record<string, unknown>, options?: Record<string, unknown>): Promise<NitroInstance>;
  prepare(nitro: unknown): Promise<void>;
  copyPublicAssets(nitro: unknown): Promise<void>;
  prerender(nitro: unknown): Promise<void>;
  build(nitro: unknown): Promise<void>;
}

/**
 * The Nitro install this build runs in-process: the project's own, found from the app root, and the framework's when the
 * project cannot see one. A project that installs the framework gets its dependencies beside it, so the app root is the
 * install that owns the app's config. A strict installer need not expose it there at all - pnpm's store keeps the
 * framework's dependencies out of the app root - and then the framework's own resolution is the only one there is.
 */
interface ResolvedNitro {
  /** Filesystem path of the package's programmatic entry. */
  entry: string;
  /** Filesystem path of the package's own package.json. */
  packageJson: string;
  version: string;
}

/**
 * Reads the ESM entry out of a Nitro package's own exports. nitropack is ESM-only: its package.json exports "." as
 * `{ types, import }`, with no `require` and no default, so a CommonJS resolve of "nitropack" throws
 * ERR_PACKAGE_PATH_NOT_EXPORTED. The entry is taken from the manifest instead, and stays a filesystem path because the
 * import at the call site wraps it in a file URL.
 */
function nitroFromPackageJson(packageJsonPath: string): ResolvedNitro {
  const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8")) as {
    version?: string;
    exports?: unknown;
  };
  const dot = typeof manifest.exports === "object" && manifest.exports !== null
    ? (manifest.exports as Record<string, unknown>)["."]
    : undefined;
  const importPath = typeof dot === "string"
    ? dot
    : typeof dot === "object" && dot !== null && typeof (dot as Record<string, unknown>).import === "string"
      ? String((dot as Record<string, unknown>).import)
      : null;
  if (!importPath) {
    throw new ResuxCliError(`${packageJsonPath} exports no ESM entry for ".", so this build cannot load Nitro from it.`);
  }
  return {
    entry: path.resolve(path.dirname(packageJsonPath), importPath),
    packageJson: packageJsonPath,
    version: String(manifest.version ?? ""),
  };
}

/**
 * The Nitro this build runs, resolved once so the CLI spawn and the in-process build cannot disagree.
 *
 * The project's own install comes first: it is the install that owns the app's Nitro config, and running the
 * framework's copy against it is the two-install boundary that fails as `Cannot resolve
 * "<framework>/node_modules/nitropack/dist/runtime//meta" from "<app>/node_modules/nitropack/dist/core/index.mjs"`.
 * The framework's own install is the fallback for a strict installer, where the framework's dependencies are not
 * reachable from the app root at all - pnpm's store keeps them out - and then there is no other copy to use.
 */
function isResolutionFailure(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "MODULE_NOT_FOUND"
    || code === "ERR_MODULE_NOT_FOUND"
    || code === "ERR_PACKAGE_PATH_NOT_EXPORTED"
    || code === "ERR_PACKAGE_IMPORT_NOT_DEFINED";
}

/**
 * The package this build resolves from the app root, spelled at run time on purpose.
 *
 * This module is reachable from the server bundle: an app's Nitro handler imports `resuxjs/node`, which re-exports this
 * file's handler, so the whole module is in the graph the deploy tracer walks. A literal "nitropack" specifier in here
 * is a static resolution the tracer follows into the app's install, and Nitro then copies that package and its whole
 * dependency tree - @esbuild's 11 MB platform binary, the rollup plugin set, @vercel/nft - into .output/server. The
 * server bundle imports none of it; measured on the default template, a literal specifier took .output from 14 MB and
 * 14 packages to 39 MB and 197.
 *
 * Assembling the name keeps the resolution and its behaviour identical while leaving nothing for the tracer to follow.
 * tests/deploy-artifact-carries-no-build-toolchain.test.ts fails if this goes back to a literal.
 */
const nitroPackageSpecifier = String.fromCharCode(110, 105, 116, 114, 111, 112, 97, 99, 107);

function resolveNitro(appRoot: string): ResolvedNitro {
  let appManifest: string;
  try {
    appManifest = createRequire(path.join(appRoot, "package.json")).resolve(`${nitroPackageSpecifier}/package.json`);
  } catch (error) {
    // Only "the app has no Nitro this way" falls back. A package that resolves but cannot be read or exported from is
    // the app's own install being wrong, and it says so rather than being replaced by the framework's copy in silence.
    if (!isResolutionFailure(error)) {
      throw error;
    }
    const entry = fileURLToPath(import.meta.resolve(nitroPackageSpecifier));
    return { ...nitroFromPackageJson(require.resolve(`${nitroPackageSpecifier}/package.json`)), entry };
  }
  return nitroFromPackageJson(appManifest);
}

/**
 * A duplicate install at the app root is only ever right when it is the same major as the framework's: a hoisted
 * plugin dependency that brings its own Nitro must not silently become the Nitro this build runs.
 */
function assertSupportedNitro(resolved: ResolvedNitro): void {
  const frameworkVersion = String(
    (JSON.parse(readFileSync(require.resolve(`${nitroPackageSpecifier}/package.json`), "utf8")) as { version?: string }).version ?? "",
  );
  const major = (value: string): string => value.split(".")[0] ?? "";
  if (major(resolved.version) === "") {
    // A manifest without a readable version is not evidence of a wrong Nitro, so it is named rather than refused.
    console.warn(
      `[resux] The Nitro at ${resolved.packageJson} carries no readable version, so this build cannot check it against `
      + `the framework's Nitro ${frameworkVersion}.`,
    );
    return;
  }
  if (major(resolved.version) === major(frameworkVersion)) {
    return;
  }
  throw new ResuxCliError(
    `This build resolved Nitro ${resolved.version} from ${resolved.packageJson}, but the framework runs Nitro `
    + `${frameworkVersion}. A hoisted or plugin-provided Nitro must not replace the app's: remove the duplicate install, `
    + `or install Nitro ${major(frameworkVersion)}.x at the app root.`,
  );
}

/**
 * Builds Nitro in this process with the config the build assembled, the way the Nitro CLI's own `build` command does it
 * (prepare, public assets, prerender, build, close), so the only difference from the CLI path is the inline config.
 * Used when a module contributed something Nitro has to receive - a handler, a server plugin, a prerender route, a
 * config extension - or when a `nitro:config` hook changed the config. A build with none of those keeps the CLI spawn
 * it has always had, so the common path still runs Nitro in its own process.
 */
async function buildNitroInProcess(
  appRoot: string,
  config: Record<string, unknown>,
  env: NodeJS.ProcessEnv,
  nitroEntry: string,
): Promise<void> {
  const handlers = Array.isArray(config.handlers) ? config.handlers as NitroHandlerContribution[] : [];
  // Imported by path, from the resolution runNitroBuild already made, so this build and the CLI spawn cannot pick
  // different installs of the same package.
  const nitro = (await import(pathToFileURL(nitroEntry).href)) as NitroProgrammaticApi;
  // The spawn runs the child with `cwd: appRoot`, so a plugin, a config file or a module's own code that resolves
  // against process.cwd() sees the app root there. In this process the same has to be true, or the same app built the
  // same way resolves relative paths differently depending on which path the build took. Restored in the finally.
  const previousCwd = process.cwd();
  // The CLI path hands the preset to the child through its environment; in this process it has to be this process's.
  const previousPreset = process.env.NITRO_PRESET;
  const previousCompat = process.env.NITRO_COMPATIBILITY_DATE;
  if (env.NITRO_PRESET) {
    process.env.NITRO_PRESET = env.NITRO_PRESET;
  }
  if (env.NITRO_COMPATIBILITY_DATE) {
    process.env.NITRO_COMPATIBILITY_DATE = env.NITRO_COMPATIBILITY_DATE;
  }
  let instance: NitroInstance | undefined;
  try {
    process.chdir(appRoot);
    instance = await nitro.createNitro({
      rootDir: appRoot,
      dev: false,
      ...config,
    });
    // A config an earlier build wrote into still carries its own resux:module-handlers block, and the merged list would
    // then register every module route twice. Ours wins, once, and the leftover block is named rather than edited: the
    // project owns that file.
    const merged = instance.options?.handlers;
    if (Array.isArray(merged)) {
      const ours = new Set(handlers.map((entry) => entry.route));
      instance.options!.handlers = [...handlers, ...merged.filter((entry) => !ours.has(entry.route ?? ""))];
    }
    // The same rule for the two lists a module can add to: the app's own nitro.config.ts is the project's, and its
    // prerender routes and plugins stay. Ours are appended once, by value, so a route or plugin the module and the
    // project both name is registered a single time.
    const mergedPrerender = (instance.options as { prerender?: { routes?: unknown[] } } | undefined)?.prerender?.routes;
    const ourPrerenderRoutes = ((config.prerender as { routes?: string[] } | undefined)?.routes ?? []);
    if (ourPrerenderRoutes.length > 0 && Array.isArray(mergedPrerender)) {
      const ours = new Set<string>(ourPrerenderRoutes);
      const options = instance.options as { prerender?: { routes?: unknown[] } };
      options.prerender = {
        ...options.prerender,
        routes: [...ourPrerenderRoutes, ...mergedPrerender.filter((route) => !ours.has(String(route)))],
      };
    }
    const mergedPlugins = (instance.options as { plugins?: unknown[] } | undefined)?.plugins;
    const ourPlugins = ((config.plugins as string[] | undefined) ?? []);
    if (ourPlugins.length > 0 && Array.isArray(mergedPlugins)) {
      const ours = new Set<string>(ourPlugins);
      const options = instance.options as { plugins?: unknown[] };
      options.plugins = [...ourPlugins, ...mergedPlugins.filter((plugin) => !ours.has(String(plugin)))];
    }
    const configFile = path.join(appRoot, "nitro.config.ts");
    const configSource = await readFile(configFile, "utf8").catch(() => "");
    if (configSource.includes("resux:module-handlers:start")) {
      console.warn(
        "[resux] nitro.config.ts still carries a resux:module-handlers block from an earlier build. Module routes are "
        + "registered by the build itself now, so that block can be deleted; it is ignored for this build.",
      );
    }
    await nitro.prepare(instance);
    await nitro.copyPublicAssets(instance);
    await nitro.prerender(instance);
    await nitro.build(instance);
  } finally {
    process.chdir(previousCwd);
    await instance?.close().catch(() => {});
    if (previousPreset === undefined) {
      delete process.env.NITRO_PRESET;
    } else {
      process.env.NITRO_PRESET = previousPreset;
    }
    if (previousCompat === undefined) {
      delete process.env.NITRO_COMPATIBILITY_DATE;
    } else {
      process.env.NITRO_COMPATIBILITY_DATE = previousCompat;
    }
  }
}

async function upgradeNitroConfigForResux(configFile: string): Promise<void> {
  let source: string;
  try {
    source = await readFile(configFile, "utf8");
  } catch {
    return;
  }

  let updated = upgradeNitroConfigSpecifier(source);
  updated = withResuxRouteOwnership(updated);

  const resuxClientAssetBlock =
    /dir:\s*["']\.resux\/client["']\s*,\s*\n\s*baseURL:\s*["']\/__resux["']\s*\n\s*\}/m;
  const match = updated.match(resuxClientAssetBlock);
  if (match && !match[0].includes("fallthrough")) {
    updated = updated.replace(
      resuxClientAssetBlock,
      match[0].replace(/\n\s*\}$/, ",\n      fallthrough: true\n    }"),
    );
  }

  if (
    !updated.includes('"/__resux/image"') &&
    updated.includes('"/api/**":')
  ) {
    updated = updated.replace(
      /(\s+)\"\/api\/\*\*\":\s*\{/,
      `    "/__resux/image": {\n      headers: {\n        "cache-control": "public, max-age=31536000, immutable"\n      }\n    },\n$1"/api/**": {`,
    );
  }

  updated = withImmutableAssetRule(updated, "/__resux/runtime/**");
  updated = withImmutableAssetRule(updated, "/__resux/chunks/**");
  updated = withImmutableAssetRule(updated, "/__resux/assets/**");
  for (const route of FIXED_NAME_MODULE_ROUTES) {
    updated = withNoStoreModuleRule(updated, route);
  }

  if (!/^\s*alias\s*:/m.test(updated)) {
    updated = updated.replace(
      /(export\s+default\s+(?:defineNitroConfig\s*\(\s*)?\{)/,
      (match) =>
        `${match}\n  alias: {\n    "@": process.cwd(),\n    "~": process.cwd()\n  },`,
    );
  }

  updated = withResuxGeneratedPlugins(updated);
  updated = withResuxGeneratedPublicAssets(updated);

  const cloudflareNodeCompatPattern = /(\bcloudflare\s*:\s*\{[\s\S]*?\bnodeCompat\s*:\s*)(?:true|false)/;
  if (cloudflareNodeCompatPattern.test(updated)) {
    updated = updated.replace(cloudflareNodeCompatPattern, "$1true");
  } else if (/\bcloudflare\s*:\s*\{/.test(updated)) {
    updated = updated.replace(
      /\bcloudflare\s*:\s*\{/,
      (match) => `${match}\n    nodeCompat: true,`,
    );
  } else {
    updated = updated.replace(
      /export\s+default\s+defineNitroConfig\s*\(\s*\{/,
      (match) => `${match}\n  cloudflare: {\n    nodeCompat: true\n  },`,
    );
  }

  if (updated === source) {
    return;
  }

  await writeFile(configFile, updated, "utf8");
  console.log("Updated nitro.config.ts with Resux compatibility defaults.");
}

/**
 * A child that ends with no exit code was killed by a signal, and "exited with code unknown" hid that. Name the signal
 * and the usual cause, and point at where Nitro's own output went.
 */
export function describeNitroBuildExit(code: number | null, signal: NodeJS.Signals | null): string {
  if (code === null && signal) {
    const hint = signal === "SIGKILL"
      ? " This usually means the operating system stopped it for using too much memory; free memory or raise the limit and build again."
      : signal === "SIGINT" || signal === "SIGTERM"
        ? " The build was interrupted."
        : "";
    return `Nitro build was stopped by ${signal} before it finished.${hint}`;
  }
  return `Nitro build failed with exit code ${code ?? "unknown"}. Its own error output is printed above this message.`;
}

async function runNitroBuild(
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  contributions?: ResuxModuleContributions,
): Promise<void> {
  await buildOptions.hooks?.callHook("nitro:init", { appRoot });
  const moduleHandlers = await collectModuleHandlers(appRoot, buildOptions);
  // The generated nitro.config.ts imports resuxjs/nitro-config, and Nitro loads that file from the app root. A project
  // that declares resuxjs but has not installed it fails there, as a resolver stack trace from inside jiti; naming it
  // here turns that into a sentence with the fix in it, before Nitro starts.
  await assertFrameworkInstalled(appRoot);
  // One resolution for both paths: a build with a module handler and a build without must run the same Nitro.
  const resolvedNitro = resolveNitro(appRoot);
  assertSupportedNitro(resolvedNitro);
  const nitroCli = path.join(
    path.dirname(resolvedNitro.packageJson),
    "dist",
    "cli",
    "index.mjs",
  );
  const nitroEnv: NodeJS.ProcessEnv = { ...process.env };
  const deployment = await resolveDeployment(appRoot, outDir, nitroEnv);
  // The config this build hands Nitro. What a module contributed through the kit lands here - its server plugins, its
  // prerender routes, its config extensions - and so does whatever a `nitro:config` hook changes. The hook used to be
  // handed a fresh literal whose mutations went nowhere, and the three contribution lists used to be collected and
  // never read: a module author following the kit docs got no error and no effect.
  const deploymentConfig: Record<string, unknown> = {
    target: deployment.target,
    nitroPreset: deployment.nitroPreset,
  };
  const nitroConfig: Record<string, unknown> = { ...deploymentConfig };
  if (moduleHandlers.length > 0) {
    nitroConfig.handlers = moduleHandlers;
  }
  const moduleServerPlugins = contributions?.serverPlugins ?? [];
  if (moduleServerPlugins.length > 0) {
    nitroConfig.plugins = [...moduleServerPlugins];
  }
  const modulePrerenderRoutes = (contributions?.prerenderRoutes ?? []).map((entry) => entry.route);
  if (modulePrerenderRoutes.length > 0) {
    nitroConfig.prerender = { routes: modulePrerenderRoutes };
  }
  await buildOptions.hooks?.callHook("nitro:config", { config: nitroConfig });
  for (const extend of contributions?.nitroConfigExtenders ?? []) {
    await extend(nitroConfig);
  }
  // Anything Nitro has to receive, or anything a hook or an extender changed, can only be delivered in this process:
  // the Nitro CLI reads the project's own nitro.config.ts and takes no config argument, so a spawned build cannot be
  // handed one without editing a file the project owns.
  // Two limits worth knowing rather than fixing: a config value that cannot be serialised (a cycle) throws here, before
  // Nitro runs, and a hook that sets a key to `undefined` reads as unchanged - harmless, since that value would not
  // survive into a config Nitro reads either.
  const configChanged = JSON.stringify(nitroConfig) !== JSON.stringify(deploymentConfig);
  // `target` and `nitroPreset` are this build's own reading of the deployment, kept in the object so a `nitro:config`
  // hook still receives them the way it always has. They are not Nitro config keys, so they come back out before the
  // config is handed to Nitro: the preset reaches it through NITRO_PRESET, which both paths already set.
  const nitroInputConfig: Record<string, unknown> = { ...nitroConfig };
  delete nitroInputConfig.target;
  delete nitroInputConfig.nitroPreset;
  const needsInProcess = moduleHandlers.length > 0
    || moduleServerPlugins.length > 0
    || modulePrerenderRoutes.length > 0
    || (contributions?.nitroConfigExtenders.length ?? 0) > 0
    || configChanged;
  if (deployment.nitroPreset && !nitroEnv.NITRO_PRESET) {
    nitroEnv.NITRO_PRESET = deployment.nitroPreset;
    console.log(
      `Detected deploy target: ${deployment.target} (${deployment.reason})`,
    );
    console.log(`Detected Nitro preset: ${deployment.nitroPreset}`);
  }
  console.log(`Building Nitro output into ${deployment.outputLabel}`);
  await buildOptions.hooks?.callHook("nitro:build:before", {
    appRoot,
    preset: deployment.nitroPreset ?? undefined,
  });

  if (needsInProcess) {
    // The build assembled a config Nitro has to receive, so it is handed over inline instead of written into the app's
    // nitro.config.ts, and the build runs in this process exactly as the CLI's own build command would: prepare, public
    // assets, prerender, build, close.
    try {
      await buildNitroInProcess(appRoot, nitroInputConfig, nitroEnv, resolvedNitro.entry);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Not a ResuxCliError: what failed inside Nitro is arbitrary, and the stack is the only evidence for it.
      throw new Error(`Nitro build failed: ${detail}`, { cause: error });
    }
  } else {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [nitroCli, "build"], {
        cwd: appRoot,
        stdio: "inherit",
        env: nitroEnv,
      });
      child.on("error", reject);
      child.on("exit", (code, signal) => {
        if (code === 0) {
          resolve();
        } else {
          reject(new Error(describeNitroBuildExit(code, signal)));
        }
      });
    });
  }

  await applyDeploymentPostBuild({
    appRoot,
    outDir,
    env: nitroEnv,
    nitroPreset: deployment.nitroPreset,
    target: deployment.target,
  });
  // Resux references app static files under /assets/* (from `@/assets/*` imports
  // and the `css` config), so mirror the app's assets/ dir into the built public
  // dir alongside public/ for production serving.
  const builtPublicDir = path.join(appRoot, ".output", "public");
  const appAssetsDir = path.join(appRoot, "assets");
  if ((await exists(appAssetsDir)) && (await exists(builtPublicDir))) {
    await cp(appAssetsDir, path.join(builtPublicDir, "assets"), {
      recursive: true,
    });
  }
  await buildOptions.hooks?.callHook("nitro:build:public-assets", {
    appRoot,
    publicDir: path.join(appRoot, ".output", "public"),
  });
}

async function assertDirectory(directory: string): Promise<void> {
  const stats = await stat(directory);
  if (!stats.isDirectory()) {
    throw new ResuxCliError(`${directory} is not a directory.`);
  }
}

/** The file's text, or undefined when it cannot be read, which is not evidence that it is unchanged. */
async function fileContents(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

async function writeDeploymentFile(
  appRoot: string,
  relativePath: string,
  contents: string,
  force: boolean,
): Promise<string> {
  const file = path.join(appRoot, relativePath);
  const present = await exists(file);

  // A file that is already exactly what this preset writes has nothing to replace. Checking that before the --force
  // gate is what lets a project deploy again without a flag it does not need, and what lets a built app boot on a
  // read-only root filesystem: nothing is written when nothing differs. A file that differs is still refused by name
  // unless --force says to replace it.
  if (present && (await fileContents(file)) === contents) {
    return relativePath;
  }

  if (!force && present) {
    throw new ResuxCliError(
      `${relativePath} already exists. Re-run with --force to overwrite it.`,
    );
  }

  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents, "utf8");
  return relativePath;
}

const DEFAULT_NITRO_COMPATIBILITY_DATE = "2026-05-02";

/**
 * The date written into a generated `nitro.config.ts`. A project that sets `compatibilityDate` gets that value; with
 * nothing set the generated file keeps the date Resux has always written, so an app that never asked for a date does not
 * change its build.
 */
async function resolveConfiguredCompatibilityDate(appRoot: string): Promise<string> {
  // Read the literal from the config file, the same way resolveConfiguredBuildDir does, so generating the Nitro config
  // never executes project code. A date written as a variable is not seen here, which is the existing behaviour of the
  // other config values the CLI reads at this stage.
  //
  // The Nitro config is read too, and only after the Resux config: `--force` regenerates `nitro.config.ts`, and a date
  // the project put in that file is the date its build has been using. Rewriting it to the built-in default silently
  // changed the app's compatibility date on a re-deploy.
  for (const names of [["resux.config.ts", "resux.config.mjs", "resux.config.js"], ["nitro.config.ts", "nitro.config.mjs", "nitro.config.js"]]) {
    for (const name of names) {
      const file = path.join(appRoot, name);
      if (!(await exists(file))) {
        continue;
      }
      try {
        const match = /compatibilityDate\s*:\s*["'`]([^"'`]+)["'`]/.exec(await readFile(file, "utf8"));
        if (match?.[1]) {
          return resolveResuxConfig({ compatibilityDate: match[1] }).compatibilityDate;
        }
      } catch {
        // Fall back to the next file, then to the generated default.
      }
    }
  }
  return DEFAULT_NITRO_COMPATIBILITY_DATE;
}

const NITRO_CONFIG_KEYS_RESUX_OWNS = new Set([
  "compatibilityDate",
  "cloudflare",
  "compressPublicAssets",
  "ignore",
  "scanDirs",
  "plugins",
  "publicAssets",
  "serverAssets",
  "handlers",
  "routeRules",
  "prerender",
]);

/**
 * Prerender routes a project maintains by hand in `nitro.config.ts`. `--force` regenerates that file, and the static
 * target rewrites its prerender block, so the routes are read first and merged back instead of replaced.
 */
async function resolveConfiguredPrerenderRoutes(appRoot: string): Promise<string[]> {
  for (const name of ["nitro.config.ts", "nitro.config.mjs", "nitro.config.js"]) {
    const file = path.join(appRoot, name);
    if (!(await exists(file))) {
      continue;
    }
    try {
      const source = await readFile(file, "utf8");
      const block = /prerender\s*:\s*\{([\s\S]*?)\n\s*\}/.exec(source);
      const body = block?.[1] ?? "";
      const routes = /routes\s*:\s*\[([\s\S]*?)\]/.exec(body)?.[1] ?? "";
      const found = [...routes.matchAll(/["'`]([^"'`]+)["'`]/g)].map((match) => match[1]!.trim()).filter(Boolean);
      // A spread or a variable contributes routes this cannot read. Say so rather than carry the literals and let the
      // rest disappear when the file is rewritten.
      const residue = routes.replace(/["'`][^"'`]*["'`]/g, "").replace(/[\s,]/g, "");
      if (residue.length > 0) {
        console.warn(
          `resux: ${name} builds prerender.routes with something other than plain strings (${residue.slice(0, 40)}), `
          + `so only the string routes are carried into the regenerated file. List those routes as strings, or re-add them after it is written.`,
        );
      }
      return found;
    } catch {
      // Fall through to the next file, then to no carried routes.
    }
  }
  return [];
}

/** Top-level keys in an existing `nitro.config.ts` that the generated file does not write, so `--force` would drop them. */
async function warnNitroConfigKeysNotOwned(appRoot: string): Promise<void> {
  for (const name of ["nitro.config.ts", "nitro.config.mjs", "nitro.config.js"]) {
    const file = path.join(appRoot, name);
    if (!(await exists(file))) {
      continue;
    }
    try {
      const source = await readFile(file, "utf8");
      const body = /defineNitroConfig\s*\(\s*\{([\s\S]*)/.exec(source)?.[1] ?? "";
      const keys: string[] = [];
      let depth = 0;
      let quote: string | null = null;
      let previous = "{";
      for (let index = 0; index < body.length; index += 1) {
        const char = body[index]!;
        if (quote) {
          if (char === "\\") index += 1;
          else if (char === quote) quote = null;
          continue;
        }
        if (char === '"' || char === "'" || char === "`") {
          let close = index + 1;
          while (close < body.length && body[close] !== char) {
            close += body[close] === "\\" ? 2 : 1;
          }
          const quoted = body.slice(index + 1, close);
          if (depth === 0 && /^\s*:/.test(body.slice(close + 1))) {
            keys.push(quoted);
          }
          index = close;
          previous = '"';
          continue;
        }
        if (char === "{" || char === "[" || char === "(") { depth += 1; previous = char; continue; }
        if (char === "}" || char === "]" || char === ")") { depth -= 1; previous = char; continue; }
        if (depth === 0 && (previous === "{" || previous === ",")) {
          const match = /^\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*:/.exec(body.slice(index));
          if (match) {
            keys.push(match[1]!);
            index += match[0].length - 1;
            previous = ":";
            continue;
          }
        }
        if (!/\s/.test(char)) previous = char;
      }
      const notOwned = keys.filter((key) => !NITRO_CONFIG_KEYS_RESUX_OWNS.has(key));
      if (notOwned.length > 0) {
        console.warn(
          `resux: ${name} sets ${notOwned.join(", ")}, which Resux does not generate. Regenerating it writes only the keys Resux owns, `
          + `so keep those keys in a Nitro plugin or re-add them after the file is written.`,
        );
      }
      return;
    } catch {
      return;
    }
  }
}

type ResolvedPerformanceHeaders = { assetMaxAge: number; routePayloadNoStore: boolean };

// These are the values the performance module publishes; a build with no module keeps them.
const DEFAULT_PERFORMANCE_HEADERS: ResolvedPerformanceHeaders = {
  assetMaxAge: 31536000,
  routePayloadNoStore: true,
};

// The generated Nitro config cannot execute project code, so the performance options are read as literals, the same
// way resolveConfiguredCompatibilityDate reads the compatibility date.
async function resolveConfiguredPerformanceHeaders(appRoot: string): Promise<ResolvedPerformanceHeaders> {
  for (const name of ["resux.config.ts", "resux.config.mjs", "resux.config.js"]) {
    const file = path.join(appRoot, name);
    if (!(await exists(file))) {
      continue;
    }
    try {
      const source = await readFile(file, "utf8");
      // Built-in module ids reach the config as "performance", "resux:performance", "resuxjs/performance" or
      // "@resuxjs/performance"; any of them means the options below apply.
      if (!/["'`](?:(?:@?resuxjs|resux)[:/])?performance["'`]/.test(source)) {
        return DEFAULT_PERFORMANCE_HEADERS;
      }
      const maxAge = /assetMaxAge\s*:\s*(\d+)/.exec(source);
      const noStore = /routePayloadNoStore\s*:\s*(true|false)/.exec(source);
      // An option set to something that is not a literal cannot be read without executing project code. Warn
      // rather than fall back silently: the developer set the option and would otherwise get the default.
      if (!maxAge && /assetMaxAge\s*:/.test(source)) {
        console.warn(
          "resux: could not read assetMaxAge from the config at build time; the generated headers use the default of " +
            `${DEFAULT_PERFORMANCE_HEADERS.assetMaxAge} seconds. Write it as a number literal to change it.`,
        );
      }
      if (!noStore && /routePayloadNoStore\s*:/.test(source)) {
        console.warn(
          "resux: could not read routePayloadNoStore from the config at build time; the generated headers use the " +
            `default of ${DEFAULT_PERFORMANCE_HEADERS.routePayloadNoStore}. Write it as a boolean literal to change it.`,
        );
      }
      return {
        assetMaxAge: maxAge ? Number(maxAge[1]) : DEFAULT_PERFORMANCE_HEADERS.assetMaxAge,
        routePayloadNoStore: noStore ? noStore[1] === "true" : DEFAULT_PERFORMANCE_HEADERS.routePayloadNoStore,
      };
    } catch {
      // Fall back to the defaults below.
    }
  }
  return DEFAULT_PERFORMANCE_HEADERS;
}

/**
 * The import line a generated nitro.config.ts starts with.
 *
 * It names the framework's own subpath rather than "nitropack/config": Nitro loads this file from the app root, and an
 * app whose root cannot see nitropack (an isolated installer such as pnpm) cannot resolve that specifier. The subpath
 * resolves through the app's resuxjs install, which is always visible, and re-exports the same identity function.
 */
const NITRO_CONFIG_IMPORT = 'import { defineNitroConfig } from "resuxjs/nitro-config";';
const LEGACY_NITRO_CONFIG_IMPORT = 'import { defineNitroConfig } from "nitropack/config";';

/**
 * Moves a nitro.config.ts the framework generated before this line changed onto the framework's subpath.
 *
 * Only the framework's own first line is rewritten: a config whose import the project edited (a different specifier, a
 * type import, different quoting) is left exactly as it is, because that import is the project's statement about what
 * it installs.
 */
export function upgradeNitroConfigSpecifier(source: string): string {
  if (!source.startsWith(LEGACY_NITRO_CONFIG_IMPORT)) {
    return source;
  }
  return NITRO_CONFIG_IMPORT + source.slice(LEGACY_NITRO_CONFIG_IMPORT.length);
}

export function createNitroConfig(
  compatibilityDate: string = DEFAULT_NITRO_COMPATIBILITY_DATE,
  performance: ResolvedPerformanceHeaders = DEFAULT_PERFORMANCE_HEADERS,
  prerenderRoutes: string[] = [],
): string {
  // Nitro's own route rules are the single place that decides the asset and payload headers, so the values the
  // performance module publishes have to be written here rather than left at their defaults.
  const assetCacheControl = `public, max-age=${performance.assetMaxAge}, immutable`;
  const routePayloadRule = performance.routePayloadNoStore
    ? `    "/__resux/route": {
      headers: {
        "cache-control": "no-store"
      }
    },
`
    : "";
  return `${NITRO_CONFIG_IMPORT}
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

function getServerPlugins(): string[] {
  const dir = path.resolve("server/plugins");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /\\.(ts|js|mjs)$/.test(f) && !f.endsWith(".d.ts"))
    .map((f) => path.join(dir, f));
}

function getResuxGeneratedPlugins(): string[] {
  const files = ["resux-halal-guard.ts", "resux-public-range.ts"].map((name) => path.resolve(".resux-nitro/plugins", name));
  return files.filter((file) => existsSync(file));
}

export default defineNitroConfig({
  compatibilityDate: ${JSON.stringify(compatibilityDate)},
  cloudflare: {
    nodeCompat: true
  },
  // Writes .br and .gz copies of compressible public files, the runtime client included, at build time.
  compressPublicAssets: true,
  // Same "@/" and "~/" app-root aliases the Vite client build and resux start use,
  // so server handlers can import them in the built Nitro output too.
  alias: {
    "@": process.cwd(),
    "~": process.cwd()
  },
  // Resux uses top-level /plugins, /modules, and /middleware for app features.
  // Nitro auto-scans these folders too. Resux owns api/routes so handlers receive the Resux event shape.
  ignore: ["./plugins/**", "./modules/**", "./middleware/**", "assets/**", "api/**", "routes/**"],
  // Keep Nitro discovery scoped to the generated adapter directory and server directory.
  scanDirs: [".resux-nitro", "server"],
  plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],
  publicAssets: [
    {
      dir: "public",
      baseURL: "/"
    },
    {
      dir: ".resux/public",
      baseURL: "/",
      fallthrough: true
    },
    {
      dir: ".resux/client",
      baseURL: "/__resux",
      fallthrough: true
    }
  ],
  serverAssets: [
    {
      baseName: "resux",
      dir: ".resux/server"
    }
  ],
  handlers: [
    {
      route: "/**",
      handler: "./.resux-nitro/handler.ts"
    }
  ],
  routeRules: {
${routePayloadRule}    "/__resux/dev-events": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/handlers/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/plugins/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/middleware/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/vue-islands/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/runtime-client.mjs": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/runtime/**": { headers: { "cache-control": "${assetCacheControl}" } },
    "/__resux/chunks/**": { headers: { "cache-control": "${assetCacheControl}" } },
    "/__resux/assets/**": { headers: { "cache-control": "${assetCacheControl}" } },
    "/__resux/client-enhancements.mjs": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/__resux/image": {
      headers: {
        "cache-control": "${assetCacheControl}"
      }
    },
    "/__resux/video": {
      headers: {
        "cache-control": "${assetCacheControl}"
      }
    },
    "/api/**": {
      headers: {
        "cache-control": "no-store"
      }
    },
    "/**": {
      headers: {
        "cache-control": "no-store"
      }
    }
  },
  prerender: {
    crawlLinks: false,
    routes: ${prerenderRoutes.length === 0
    ? "[]"
    : `[\n      ${prerenderRoutes.map((route) => JSON.stringify(route)).join(",\n      ")}\n    ]`}
  }
});
`;
}

const NITRO_HALAL_GUARD_PLUGIN_FILE = ".resux-nitro/plugins/resux-halal-guard.ts";
const NITRO_PUBLIC_RANGE_PLUGIN_FILE = ".resux-nitro/plugins/resux-public-range.ts";

function createNitroPublicRangePlugin(): string {
  return `import { defineNitroPlugin } from "nitropack/runtime/plugin";
import { defineEventHandler } from "h3";
import { publicAssetRangeResponse } from "resuxjs/node";

// Nitro serves public files whole and ignores Range, so a media element cannot seek in anything a Resux app serves
// from public/. This layer answers the requests that ask for a range and returns for everything else: no Range
// header, a range this server cannot honour precisely, or a path that is not a public file all fall through to nitro
// exactly as before, with its mime handling, caching, route rules and .gz variants.
//
// It is a layer in front of nitro's public asset middleware, not a request hook. A hook cannot stop the chain - nitro
// runs its handlers after the hook regardless - so a hook that answered the request left nitro to set headers on a
// response that was already sent, and every ranged request logged ERR_HTTP_HEADERS_SENT. Returning a value from a
// layer does stop the chain, and h3 does not write a body for an event it has already answered.
export default defineNitroPlugin((nitroApp) => {
  const handler = defineEventHandler((event) => publicAssetRangeResponse(event));
  nitroApp.h3App.stack.unshift({ route: "/", handler });
});
`;
}

function createNitroHalalGuardPlugin(): string {
  return `import { defineNitroPlugin } from "nitropack/runtime/plugin";
import { createResuxNodeHandler } from "resuxjs/node";

// Creating the handler runs the Halal report guard. Doing it here checks the report once, when the server boots,
// and a report that fails verification stops startup instead of the first request.
export default defineNitroPlugin(() => {
  if (import.meta.dev || import.meta.prerender) return;
  createResuxNodeHandler();
});
`;
}

function createNitroHandler(): string {
  return `import { fromNodeMiddleware } from "h3";
import { createResuxNodeHandler } from "resuxjs/node";
import { useNitroApp } from "nitropack/runtime";

let resuxHandler: any;
function getResuxHandler() {
  if (!resuxHandler) {
    let hooks: any;
    let localFetch: any;
    try {
      const nitroApp = useNitroApp();
      hooks = nitroApp?.hooks;
      localFetch = nitroApp?.localFetch ? nitroApp.localFetch.bind(nitroApp) : undefined;
    } catch {}
    resuxHandler = createResuxNodeHandler({ hooks, localFetch });
  }
  return resuxHandler;
}

export default fromNodeMiddleware((req, res, next) => {
  const handler = getResuxHandler();
  handler(req, res);

  if (res.writableEnded) {
    return;
  }

  const done = () => {
    res.off("finish", done);
    res.off("close", done);
    next();
  };

  res.once("finish", done);
  res.once("close", done);
});
`;
}

/**
 * The dev server's plugin list. The Halal guard sits here as well as in the production bundler: a module the content
 * scan never reads has to fail in dev too, or the dev verdict says allowed for a file the build refuses.
 */
export function createDevVitePlugins(
  appRoot: string,
  outDir: string,
  vuePlugin: unknown,
  contributions?: ResuxModuleContributions,
): unknown[] {
  return [
    vuePlugin,
    createDevHalalInlinedModuleGuard(appRoot, outDir),
    ...(contributions?.vitePlugins ?? []),
  ];
}

/**
 * The dev server's module aliases.
 *
 * `vue` is the runtime-only ESM entry here for the same reason the production client build and the island build
 * alias it that way: `require.resolve("vue")` answers with the CommonJS build that carries the template compiler,
 * so the dev client would ship the compiler and would render a runtime `template` string that the production client
 * cannot compile. A component that works in dev and fails in production is the divergence this keeps out.
 */
export function createDevResolveAlias(
  appRoot: string,
  outDir: string,
): Record<string, string> {
  return {
    "/__resux/runtime-client.mjs": path.join(
      outDir,
      "vite-client",
      "runtime-client.mjs",
    ),
    vue: vueRuntimeEntry(),
    "@": normalizePath(appRoot),
    "~": normalizePath(appRoot),
  };
}

async function startViteDevServer(
  outDir: string,
  buildOptions: BuildOptions,
  cliOptions: CliOptions,
  contributions?: ResuxModuleContributions,
): Promise<ViteDevServer> {
  const appRoot = path.dirname(outDir);
  const [{ createServer: createViteServer }, { default: vuePlugin }] =
    await Promise.all([
      importRuntimeModule<typeof import("vite")>("vite"),
      importRuntimeModule<typeof import("@vitejs/plugin-vue")>("@vitejs/plugin-vue"),
    ]);
  const hmrPort = 30000 + Math.floor(Math.random() * 20000);
  const viteConfig: Record<string, unknown> = {
    root: path.join(outDir, "vite-client"),
    configFile: false,
    publicDir: false,
    appType: "custom",
    clearScreen: false,
    logLevel: "warn",
    plugins: createDevVitePlugins(appRoot, outDir, vuePlugin(), contributions),
    resolve: {
      alias: createDevResolveAlias(appRoot, outDir),
    },
    server: {
      middlewareMode: true,
      host: cliOptions.host,
      https: cliOptions.https ? {} : false,
      hmr: {
        port: hmrPort,
      },
      watch: {
        // chokidar 4 and 5 dropped glob support, so the glob strings this used to hold ignored nothing: every
        // directory of the dependency tree was watched, and a low inotify limit crashed `resux dev`.
        ignored: (watchedPath: string) => devWatchIgnored(watchedPath, appRoot, outDir),
      },
    },
  };
  await buildOptions.hooks?.callHook("vite:extendConfig", {
    config: viteConfig,
    dev: true,
  });
  const vite = await createViteServer(viteConfig as Parameters<typeof createViteServer>[0]);
  await buildOptions.hooks?.callHook("vite:serverCreated", { server: vite });

  console.log("Vite dev middleware ready for Resux client modules.");
  return vite;
}

function startDevWatcher(
  vite: ViteDevServer,
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  devBuildState: { error?: string },
): void {
  let lastSourceMtime = latestSourceMtime(appRoot, outDir);
  const handleChange = (changedPath: string) => {
    if (shouldSkipDevWatch(changedPath, appRoot, outDir)) {
      return;
    }

    devBuildDirty = true;
    buildOptions.changedPath = changedPath;
    void ensureDevBuild(appRoot, outDir, buildOptions, vite)
      .then((rebuilt) => {
        if (rebuilt) {
          devBuildState.error = undefined;
          void buildOptions.hooks?.callHook("dev:reload", { appRoot, changedPath });
          notifyDevReloadClients("reload");
        }
      })
      .catch((error) => {
        if (isResuxCompileError(error)) {
          devBuildState.error = error.message;
        }
        void buildOptions.hooks?.callHook("dev:error", { appRoot, error });
        console.error(
          error instanceof Error ? (error.stack ?? error.message) : error,
        );
      });
  };

  // Vite watches the project root itself, and the ignore predicate above keeps the dependency tree out of it. Adding
  // the root again with a "**/*" glob only re-walked it: chokidar 5 reads a glob as a literal path.
  vite.watcher.add(devWatchTargets(appRoot));
  vite.watcher.on("all", (_event, changedPath) => {
    handleChange(changedPath);
  });

  // One recursive watcher per source target rather than one over the whole root, and an error from any of them is
  // reported instead of becoming an unhandled 'error' event that ends the dev server.
  const sourceWatcher = createDevSourceWatcher(appRoot, {
    onChange: handleChange,
    onError: (error, target) => {
      console.warn(describeDevWatchError(error, target));
    },
  });

  const poller = setInterval(() => {
    const nextSourceMtime = latestSourceMtime(appRoot, outDir);
    if (nextSourceMtime > lastSourceMtime) {
      lastSourceMtime = nextSourceMtime;
      handleChange(appRoot);
    }
  }, 500);
}

function shouldSkipDevWatch(
  changedPath: string,
  appRoot: string,
  outDir: string,
): boolean {
  const resolved = path.resolve(changedPath);
  const generatedMediaRoots = [
    path.resolve(appRoot, "public", "_resux", "generated", "images"),
    path.resolve(appRoot, "public", "_resux", "generated", "videos"),
  ];
  const nitroDir = path.resolve(appRoot, ".nitro");
  const resuxNitroDir = path.resolve(appRoot, ".resux-nitro");
  return (
    isPathWithinBoundary(path.resolve(outDir), resolved) ||
    isPathWithinBoundary(nitroDir, resolved) ||
    isPathWithinBoundary(resuxNitroDir, resolved) ||
    generatedMediaRoots.some((root) => isPathWithinBoundary(root, resolved)) ||
    resolved.includes(`${path.sep}node_modules${path.sep}`) ||
    resolved.includes(`${path.sep}dist${path.sep}`) ||
    !isPathWithinBoundary(path.resolve(appRoot), resolved)
  );
}

function latestSourceMtime(root: string, outDir: string): number {
  let latest = 0;

  const visit = (current: string): void => {
    if (
      shouldSkipDevWatch(current, root, outDir) &&
      path.resolve(current) !== path.resolve(root)
    ) {
      return;
    }

    let stats;
    try {
      stats = statSync(current);
    } catch {
      return;
    }

    latest = Math.max(latest, stats.mtimeMs);
    if (!stats.isDirectory()) {
      return;
    }

    let entries;
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }

    for (const entry of entries) {
      visit(path.join(current, entry));
    }
  };

  visit(root);
  return latest;
}

// Exported and returning the listener so a test can start the real server, fetch from it and close it: the flag that
// reaches the opener runs inside this function, and what it does to the process is only visible from outside it.
/**
 * The page a dev server serves while its first build is failing.
 *
 * The compiler's message is the whole content: which file, which line, why, and the docs link it already carries. It is
 * escaped and rendered as text, because the message contains the author's own source and must not be interpreted as
 * markup. Nothing here runs for a server that started from a good build, and a crash after a good build is untouched.
 */
// The compiler is a build-time dependency: importing it here for its error class would drag the whole compiler, and
// the toolchain behind it, into everything that loads the CLI, which is not what a server runs. The class names
// itself, so the check is on the name and the module graph stays as it was.
function isResuxCompileError(error: unknown): error is Error {
  return error instanceof Error && error.name === "ResuxCompileError";
}

export function writeDevBuildErrorPage(response: ServerResponse, message: string): void {
  const escape = (value: string) => value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const body = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Resux dev: the build failed</title>
<style>body{font:14px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;margin:0;padding:24px;background:#1b1b1f;color:#e7e7ea}
h1{font:600 18px/1.4 system-ui,sans-serif;margin:0 0 12px}pre{white-space:pre-wrap;background:#26262c;padding:16px;border-radius:8px}
p{color:#a9a9b3}</style></head>
<body><h1>The build failed, so every route shows this until it compiles</h1>
<pre>${escape(message)}</pre>
<p>Fix the file above and the dev server rebuilds on save.</p></body></html>`;
  response.statusCode = 500;
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.setHeader("cache-control", "no-store");
  response.end(body);
}

export async function startServer(options: {
  appRoot: string;
  outDir: string;
  port: number;
  host?: string;
  open?: boolean;
  https?: boolean;
  dev: boolean;
  /** The command the user ran, so the banner names the server they started rather than the one it resembles. */
  label?: "dev" | "preview" | "start";
  buildOptions: BuildOptions;
  vite?: ViteDevServer;
  securityHeaders: boolean;
  /**
   * Set while a dev build is failing, so every route shows the compiler's message instead of refusing the connection.
   * A successful rebuild clears it, which is what makes the dev server recover without a restart.
   */
  devBuildState?: { error?: string };
}): Promise<ReturnType<typeof createHttpServer>> {
  const server = createHttpServer((request, response) => {
    if (options.devBuildState?.error) {
      writeDevBuildErrorPage(response, options.devBuildState.error);
      return;
    }
    void handleRequest(request, response, options);
  });

  const boundPort = await listenOnAvailablePort(
    server,
    options.port,
    options.host,
  );

  if (boundPort !== options.port) {
    console.log(`Port ${options.port} is busy, using ${boundPort} instead.`);
  }

  // The address the socket actually took, not the one the flag asked for: with no host the server binds every
  // interface, and a banner that says localhost then sends the person trying to reach it from another machine to an
  // address that only answers on this one.
  const bound = server.address();
  const boundHost = bound && typeof bound === "object" ? bound.address : options.host;
  const url = formatServerUrl({ https: options.https, host: boundHost, port: boundPort });
  // `start` and `preview` run the same production server, so the banner names the command that was run: a project
  // following the README's `npm run start` used to be told it had started a preview server.
  console.log(
    `Resux ${options.label ?? (options.dev ? "dev" : "preview")} server running at ${url}`,
  );
  if (options.open) {
    openInBrowser(url);
  }
  return server;
}

/** Whether a `--host` value names this machine only. An absent host is not local: it listens on every interface. */
export function bindsToLoopbackOnly(host?: string): boolean {
  if (!host) return false;
  const value = host.trim().toLowerCase();
  return value === "localhost" || value === "127.0.0.1" || value === "::1" || value === "[::1]";
}

async function listenOnAvailablePort(
  server: ReturnType<typeof createHttpServer>,
  requestedPort: number,
  host?: string,
): Promise<number> {
  const maxAttempts = 20;

  for (let offset = 0; offset < maxAttempts; offset++) {
    const portToTry = requestedPort + offset;

    try {
      await listen(server, portToTry, host);
      return portToTry;
    } catch (error) {
      if (!isAddressInUse(error) || offset === maxAttempts - 1) {
        throw error;
      }
    }
  }

  throw new ResuxCliError(
    `No available port found from ${requestedPort} to ${requestedPort + maxAttempts - 1}.`,
  );
}

function listen(
  server: ReturnType<typeof createHttpServer>,
  portToTry: number,
  host?: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error & { code?: string }) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };

    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(portToTry, host);
  });
}

function isAddressInUse(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && error.code === "EADDRINUSE"
  );
}

/**
 * The command that opens a URL in the platform's default browser.
 *
 * Separate from the spawn so the platform choice and the failure below can each be read on their own; a test passes
 * its own command instead of pretending to be another OS.
 */
function browserOpenerCommand(url: string): { file: string; args: string[] } {
  return process.platform === "win32"
    ? { file: "cmd", args: ["/c", "start", "", url] }
    : process.platform === "darwin"
      ? { file: "open", args: [url] }
      : { file: "xdg-open", args: [url] };
}

/**
 * `--open` is a convenience, so failing to open a browser must not fail the server.
 *
 * A container, a headless CI box and a minimal image have no `xdg-open`; the spawn then emits an `error` event, and an
 * unhandled `error` on a child process is thrown by Node and ends the process. That happened after the banner had
 * already printed the address: `resux dev --open` told the developer where the app was and then exited, leaving
 * nothing to open. The address is already on screen, so the missing opener is a note.
 */
export function openInBrowser(
  url: string,
  command: { file: string; args: string[] } = browserOpenerCommand(url),
): void {
  const child = spawn(command.file, command.args, {
    stdio: "ignore",
    detached: true,
  });
  child.on("error", (error: Error) => {
    console.warn(
      `[resux] Could not open ${url} in a browser (${error.message}). The server is still running; open the address yourself.`,
    );
  });
  child.unref();
}

function requestOriginFromHeaders(request: IncomingMessage): string {
  const forwardedProto = firstHeaderValue(request.headers["x-forwarded-proto"]);
  const forwardedHost = firstHeaderValue(request.headers["x-forwarded-host"]);
  const encrypted = Boolean(
    (request.socket as typeof request.socket & { encrypted?: boolean })
      .encrypted,
  );
  const proto = forwardedProto ?? (encrypted ? "https" : "http");
  const host =
    forwardedHost ?? firstHeaderValue(request.headers.host) ?? "localhost:3000";
  return `${proto}://${host}`;
}

function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) {
    return value[0]?.split(",")[0]?.trim();
  }
  return value?.split(",")[0]?.trim();
}

async function fetchMediaSourceOrRespond(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  kind: "image" | "video",
) {
  try {
    return await fetchResuxMediaSource(sourceUrl, {
      requestOrigin,
      accept: firstHeaderValue(request.headers.accept),
      maxBytes: kind === "image" ? RESUX_IMAGE_MAX_SOURCE_BYTES : RESUX_VIDEO_MAX_SOURCE_BYTES,
      trustedLoopbackPort: request.socket.localPort ?? undefined,
    });
  } catch (error) {
    const statusCode = error instanceof ResuxMediaFetchError ? error.statusCode : 502;
    const message = error instanceof ResuxMediaFetchError
      ? error.message
      : `Failed to fetch ${kind} source.`;
    response.writeHead(statusCode, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({ error: message }));
    return null;
  }
}

function respondMediaJsonError(
  response: ServerResponse,
  statusCode: number,
  error: string,
): void {
  response.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify({ error }));
}

type ResuxMediaTransformResult = {
  buffer: Buffer;
  contentType: string;
};

async function fetchAndTransformMediaSource(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  kind: "image" | "video",
  needsTransform: boolean,
  transform: (
    sourceBuffer: Buffer,
    sourceContentType: string | null,
  ) => Promise<ResuxMediaTransformResult | null>,
  transformFailureMessage: string,
  fallbackContentType: string,
  fallbackUrl: URL | null = null,
): Promise<{ body: Buffer; contentType: string } | null> {
  const upstream = await fetchMediaSourceOrRespond(
    request,
    response,
    sourceUrl,
    requestOrigin,
    kind,
  );
  if (!upstream) {
    return null;
  }
  if (!upstream.response.ok) {
    if (fallbackUrl && await serveResuxImageFallback(request, response, fallbackUrl, requestOrigin)) {
      return null;
    }
    respondMediaJsonError(
      response,
      upstream.response.status,
      `${kind === "image" ? "Image" : "Video"} source request failed with status ${upstream.response.status}.`,
    );
    return null;
  }

  const sourceBuffer = upstream.body ?? Buffer.alloc(0);
  const sourceContentType = upstream.response.headers.get("content-type");
  const transformed = await transform(sourceBuffer, sourceContentType);
  if (needsTransform && !transformed) {
    if (fallbackUrl && await serveResuxImageFallback(request, response, fallbackUrl, requestOrigin)) {
      return null;
    }
    respondMediaJsonError(response, 501, transformFailureMessage);
    return null;
  }

  return {
    body: transformed?.buffer ?? sourceBuffer,
    contentType: transformed?.contentType ?? sourceContentType ?? fallbackContentType,
  };
}

function fetchAndTransformImageSource(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  options: ResuxImageRequestOptions,
  fallbackUrl: URL | null,
): Promise<{ body: Buffer; contentType: string } | null> {
  return fetchAndTransformMediaSource(
    request,
    response,
    sourceUrl,
    requestOrigin,
    "image",
    shouldTransformImage(options),
    (sourceBuffer, sourceContentType) =>
      transformResuxImage(sourceBuffer, sourceContentType, options),
    sharpFactoryLoadError
      ?? "Image transform failed. Verify source format and requested modifiers.",
    "application/octet-stream",
    fallbackUrl,
  );
}

/**
 * The fallback an image request may name. Only this origin is fetched, so a request cannot turn the endpoint into a
 * proxy for another host. A relative path resolves against the request origin; an absolute URL has to match it.
 */
function resolveResuxImageFallback(rawFallback: string | null, requestOrigin: string): URL | null {
  const fallback = (rawFallback ?? "").trim();
  if (!fallback || fallback.startsWith("//")) {
    return null;
  }
  if (fallback.startsWith("/")) {
    return new URL(fallback, requestOrigin);
  }
  try {
    const parsed = new URL(fallback);
    if (parsed.origin === new URL(requestOrigin).origin) {
      return parsed;
    }
  } catch {
    // An invalid URL is not a fallback this endpoint will fetch.
  }
  return null;
}

/**
 * Serves a configured fallback in place of an error, so a failed transform or a missing source still answers with an
 * image. The response is cached briefly rather than immutably: the same request can start succeeding once the source
 * or the transform is fixed, and a year-long cache would hide the fix.
 */
async function serveResuxImageFallback(
  request: IncomingMessage,
  response: ServerResponse,
  fallbackUrl: URL,
  requestOrigin: string,
): Promise<boolean> {
  try {
    // A fallback that hangs must not hang the image response: give up and let the caller report the real error.
    const fetched = await fetch(fallbackUrl.href, {
      headers: { accept: "image/*" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!fetched.ok) {
      return false;
    }
    const body = Buffer.from(await fetched.arrayBuffer());
    if (body.length === 0) {
      return false;
    }
    response.writeHead(200, {
      "content-type": fetched.headers.get("content-type") ?? "application/octet-stream",
      "cache-control": "public, max-age=60",
      "x-resux-image-fallback": "1",
      vary: "Accept",
    });
    if ((request.method ?? "GET") === "HEAD") {
      response.end();
      return true;
    }
    response.end(body);
    return true;
  } catch {
    return false;
  }
}

function fetchAndTransformVideoSource(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  options: ResuxVideoRequestOptions,
  sourceIdentity: string,
): Promise<{ body: Buffer; contentType: string } | null> {
  return fetchAndTransformMediaSource(
    request,
    response,
    sourceUrl,
    requestOrigin,
    "video",
    shouldTransformVideo(options),
    (sourceBuffer) => transformResuxVideo(sourceBuffer, sourceIdentity, options),
    ffmpegBinaryLoadError
      ?? ffmpegTransformLastError
      ?? "Video transform failed. Verify ffmpeg availability and requested options.",
    mimeTypeFromVideoFormat(
      options.format ?? inferVideoFormatFromSource(sourceIdentity) ?? "mp4",
    ),
  );
}

function readPort(value: string | undefined, fallback: number): number {
  if (!value) {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new ResuxCliError(
      `PORT must be an integer from 1 to 65535. Received "${value}".`,
    );
  }

  return parsed;
}

function printHelp(): void {
  console.log(`resux ${version}

Usage:
  resux dev [app-root] [options]
  resux init [project-dir] [options]
  resux build [app-root] [options]
  resux compile [app-root] [options]
  resux prepare [app-root] [options]
  resux preview [app-root] [options]
  resux start [app-root] [options]
  resux inspect [app-root] [target] [options]
  resux check [app-root] [options]
  resux deploy [app-root] [options]
  resux halal <command> [app-root]

Commands:
  init      Scaffold a new Resux app
  dev       Start the Resux dev server with Vite middleware
  build     Build server/client output into .resux and Nitro .output
  compile   Build only the lower-level .resux output
  prepare   Generate safe files, generated directories, manifests, and type stubs
  preview   Serve the built app, rebuilding when needed
  start     Alias for preview, intended for production Node servers
  inspect   Print build/debug metadata (routes/plugins/enhancements/middleware/imports/components/build/images/server/packages/templates/bundles/seo)
  check     Validate a Resux user project structure and build readiness
  deploy    Generate Node, Docker, or Nitro deployment files
  halal     Check a project against Halal Core, or work with its report and review files

Options:
  --security-headers  Serve the framework's default production security headers, including in dev
  --no-security-headers
                      Stop serving the framework's default security headers; headers an app module or the
                      config sets are still sent
  --json              Print JSON output for inspect
  --open              Open the app in your default browser
  --https             Emit HTTPS dev/preview URL (transport stays HTTP locally)
  --debug             Print debug diagnostics
  --trace-build       Enable build trace diagnostics
  --preset <preset>   Deployment preset for deploy: node, docker, or nitro
  --force             Overwrite existing deployment files
  --fix               Apply safe autofixes for check/dev/build/prepare missing files
  --ai-delivery       With check: report what a crawler that does not run JavaScript receives for each built page
  -p, --port <port>   Set the server port, default 3000 or PORT
  --host <host>       Set the server host
  -v, --version       Print the Resux version
  -h, --help          Show this help message
`);
}

/**
 * A path the server cannot read is a bad request, not a page. Percent-encoding that is not valid UTF-8 (%ff, a lone
 * %) used to throw out of the route matcher as a 500, and an encoded control character (%00, %0a) reached a page as a
 * route param. No route means either, so both answer 400 before routing.
 */
function isWellFormedRequestPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return !/[\u0000-\u001f\u007f]/.test(decoded);
}

function printHalalHelp(): void {
  console.log(`resux ${version}

Halal Core

Usage:
  resux halal check [app-root]
  resux halal report [app-root]
  resux halal explain [app-root]
  resux halal submit-review [app-root]
  resux halal verify-review [app-root]

Commands:
  check          Evaluate the project and print the status
  report         Generate the machine-readable and human-readable reports
  explain        Explain the detected categories and reasons
  submit-review  Create halal-review-request.json for a human reviewer
  verify-review  Verify a local signed halal-review-approval.json

Options:
  -h, --help     Show this help message
`);
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: {
    appRoot: string;
    outDir: string;
    dev: boolean;
    buildOptions: BuildOptions;
    vite?: ViteDevServer;
    securityHeaders: boolean;
    hooks?: any;
  },
): Promise<void> {
  const rawSetHeader = response.setHeader.bind(response);
  response.setHeader = function (name: string, value: any) {
    if (response.headersSent) {
      return response;
    }
    return rawSetHeader(name, value);
  };

  const rawWriteHead = response.writeHead.bind(response);
  response.writeHead = function (statusCode: number, ...args: any[]) {
    if (response.headersSent) {
      return response;
    }
    return rawWriteHead(statusCode, ...args);
  };

  const requestOrigin = requestOriginFromHeaders(request);
  const requestUrl = safeParseRequestUrl(request.url, requestOrigin);

  try {
    applyDefaultSecurityHeaders(response, options.securityHeaders);
    if (!requestUrl) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end("Not found");
      return;
    }

    if (!isWellFormedRequestPath(requestUrl.pathname)) {
      response.writeHead(400, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end("Bad Request");
      return;
    }

    if (
      options.dev &&
      options.vite &&
      (isViteInternalRequest(requestUrl.pathname) || requestUrl.pathname.endsWith(".css"))
    ) {
      await serveViteMiddleware(request, response, options.vite);
      if (response.writableEnded) {
        return;
      }
    }

    if (options.dev && requestUrl.pathname === "/__resux/dev-events") {
      serveDevEvents(request, response);
      return;
    }

    if (requestUrl.pathname === "/__resux/resux-placeholder.svg") {
      serveResuxPlaceholderAsset(response);
      return;
    }

    if (requestUrl.pathname === "/__resux/health") {
      await serveHealthCheck(response, options);
      return;
    }

    if (requestUrl.pathname === "/__resux/route" || requestUrl.pathname.startsWith("/__resux/route/payloads/")) {
      let routePath = "";
      if (requestUrl.pathname === "/__resux/route") {
        routePath = requestUrl.searchParams.get("path") || "/";
      } else {
        const sub = requestUrl.pathname.slice("/__resux/route/payloads/".length);
        if (sub === "index.json") {
          routePath = "/";
        } else {
          routePath = "/" + sub.replace(/\.json$/, "");
        }
      }
      requestUrl.searchParams.set("path", routePath);
      await serveRoutePayload(request, response, requestUrl, options, requestOrigin);
      return;
    }

    if (requestUrl.pathname === "/__resux/image") {
      await serveResuxImage(request, response, requestUrl, requestOrigin, options);
      return;
    }

    if (requestUrl.pathname === "/__resux/video") {
      await serveResuxVideo(request, response, requestUrl, requestOrigin, options);
      return;
    }

    if (requestUrl.pathname.startsWith("/_resux/generated/images/")) {
      await serveGeneratedResuxImage(
        request,
        response,
        requestUrl,
        requestOrigin,
        options.appRoot,
      );
      return;
    }

    if (requestUrl.pathname.startsWith("/_resux/generated/videos/")) {
      await serveGeneratedResuxVideo(
        request,
        response,
        requestUrl,
        requestOrigin,
        options.appRoot,
      );
      return;
    }

    if (requestUrl.pathname.startsWith("/__resux/")) {
      if (activeDevBuild) {
        await activeDevBuild;
      }
      if (
        options.dev &&
        options.vite &&
        resolveResuxViteAssetUrl(requestUrl.pathname)
      ) {
        await serveViteResuxAsset(response, options.vite, requestUrl.pathname, options.outDir);
        return;
      }
      await serveResuxAsset(
        request,
        response,
        options.outDir,
        path.join(options.appRoot, ".output", "public"),
        requestUrl.pathname,
        { dev: options.dev },
      );
      return;
    }

    if (options.dev) {
      await ensureDevBuild(
        options.appRoot,
        options.outDir,
        options.buildOptions,
        options.vite,
      );
    }

    const manifest = await importManifest(options.outDir, options.dev);
    const routeRule = matchRouteRule(manifest.routeRules, requestUrl.pathname);
    applyRouteRuleHeaders(response, routeRule);

    if (routeRule?.cors && request.method === "OPTIONS") {
      response.writeHead(204);
      response.end();
      return;
    }

    if (routeRule?.redirect) {
      serveRouteRuleRedirect(response, routeRule.redirect);
      return;
    }

    const publicHandled = await servePublicFile(
      request,
      response,
      options.appRoot,
      requestUrl.pathname,
      options.dev,
    );
    if (publicHandled) {
      return;
    }

    // The generated nitro.config.ts declares "/**" and "/api/**" as noStore, and a page or API response can carry a
    // session or a per-user record, so a response the app's own route rules do not cache is not cacheable. Applied
    // after public files (which set their own cache-control) and before middleware, handlers and page renders, so a
    // handler or middleware that sets its own header still wins.
    applyDefaultNoStore(response);

    const middlewareHandled = await runServerMiddleware(
      request,
      response,
      requestUrl,
      manifest,
      options.appRoot,
    );
    if (middlewareHandled) {
      return;
    }

    const serverHandled = await serveServerHandler(
      request,
      response,
      requestUrl,
      manifest,
      routeRule,
      options.appRoot,
    );
    if (serverHandled) {
      return;
    }

    // A write to a page is 405, but a write to an unknown path still falls through to 404.
    const pageMethod = (request.method ?? "GET").toUpperCase();
    if (!["GET", "HEAD", "OPTIONS"].includes(pageMethod) && manifest.matchRoute(requestUrl.pathname)) {
      response.writeHead(405, {
        "content-type": "text/plain; charset=utf-8",
        allow: "GET, HEAD, OPTIONS",
        "cache-control": "no-store",
      });
      response.end("Method Not Allowed");
      return;
    }

    const rendered = await renderRoute(
      requestUrl,
      options,
      manifest,
      requestOrigin,
      request.headers["user-agent"],
      normalizeRequestHeaders(request.headers),
    );

    if (!rendered) {
      await serveErrorDocument(
        response,
        options,
        manifest,
        404,
        "Page not found",
        normalizeRequestHeaders(request.headers),
        requestUrl.pathname,
      );
      return;
    }

    if ("type" in rendered && rendered.type === "redirect") {
      response.writeHead(rendered.statusCode, { location: rendered.to });
      response.end();
      return;
    }

    if ("type" in rendered && rendered.type === "abort") {
      await serveErrorDocument(
        response,
        options,
        manifest,
        rendered.statusCode,
        rendered.message,
        normalizeRequestHeaders(request.headers),
      );
      return;
    }

    warnPrerenderedAsyncDataErrors(request.headers, requestUrl.pathname, rendered.payload);

    const normalizedRendered = withPrioritizedHeadImagePreloads(rendered);
    let html = promoteDocumentImagePreloads(
      await renderDocumentAsync(normalizedRendered, "Resux App", {
        runtimeClientSrc: options.dev ? null : manifest.runtimeClientSrc,
        devReload: options.dev,
        vueIslandCss: manifest.vueIslandCss,
        hooks: options.hooks ?? options.buildOptions?.hooks,
      }),
    );

    const pageScan = await getHalalResponseScanner(options.appRoot).scanResponse({
      kind: "html",
      route: requestUrl.pathname,
      body: html,
    });
    if (pageScan.outcome === "refuse") {
      serveHalalRefusedResponse(response, "html", pageScan);
      return;
    }

    if (options.dev && devHalalOverlayScript) {
      html = html.replace("</body>", `<script>${devHalalOverlayScript}</script></body>`);
    }

    if (!response.headersSent) {
      response.writeHead(routeRule?.statusCode ?? 200, {
        "content-type": "text/html; charset=utf-8",
      });
    }
    response.end(html);
  } catch (error) {
    console.error("Request failed:", error);
    if (response.writableEnded || response.headersSent) {
      try {
        if (!response.writableEnded) {
          response.end();
        }
      } catch {}
      return;
    }
    await serveErrorDocument(response, options, undefined, resolveErrorStatusCode(error), error, normalizeRequestHeaders(request.headers));
  }
}

type PrerenderAsyncDataPayload = {
  scopes: Record<string, { asyncData?: Record<string, { error: { name: string; message: string } | null }> }>;
};

export function collectPrerenderAsyncDataErrors(
  headers: Record<string, string | string[] | undefined>,
  payload: PrerenderAsyncDataPayload,
): string[] {
  if (!headers["x-nitro-prerender"]) {
    return [];
  }
  const found: string[] = [];
  for (const scope of Object.values(payload.scopes)) {
    for (const [key, entry] of Object.entries(scope.asyncData ?? {})) {
      if (entry.error) {
        found.push(`${key}: ${entry.error.message}`);
      }
    }
  }
  return found;
}

function warnPrerenderedAsyncDataErrors(
  headers: Record<string, string | string[] | undefined>,
  pathname: string,
  payload: PrerenderAsyncDataPayload,
): void {
  const errors = collectPrerenderAsyncDataErrors(headers, payload);
  if (errors.length > 0) {
    console.warn(
      `[resux] Prerendering ${pathname} captured ${errors.length} async data error(s) and they will be baked into the static HTML: ${errors.join("; ")}. Fix the data source, or exclude this route from the static target.`,
    );
  }
}

function safeParseRequestUrl(rawUrl: string | undefined, requestOrigin: string): URL | null {
  const candidate = typeof rawUrl === "string" ? rawUrl.trim() : "/";
  if (!candidate) {
    return null;
  }
  if (candidate.startsWith("//")) {
    return null;
  }
  try {
    return new URL(candidate, requestOrigin);
  } catch {
    return null;
  }
}

function serveResuxPlaceholderAsset(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "image/svg+xml; charset=utf-8",
    "cache-control": "public, max-age=31536000, immutable",
  });
  response.end(RESUX_PLACEHOLDER_SVG);
}

async function serveErrorDocument(
  response: ServerResponse,
  options: {
    appRoot: string;
    outDir: string;
    dev: boolean;
    buildOptions: BuildOptions;
    vite?: ViteDevServer;
    securityHeaders: boolean;
    hooks?: any;
  },
  loadedManifest: LoadedManifest | undefined,
  statusCode: number,
  error: unknown,
  requestHeaders?: Record<string, string>,
  pathname?: string,
): Promise<void> {
  if (response.writableEnded || response.headersSent) {
    try {
      if (!response.writableEnded) {
        response.end();
      }
    } catch {}
    return;
  }
  const statusMessage = resolveErrorStatusMessage(statusCode);
  const errorPayload = createErrorPayload(
    error,
    statusCode,
    statusMessage,
    options.dev,
  );

  // server/api is mounted at /api, so a path under it is a JSON endpoint even when no handler matched. A $fetch to a
  // typo'd path has to get JSON it can read, not the site's HTML error page. A client that asked for JSON gets it too,
  // on any path.
  if (wantsJsonErrorBody(requestHeaders) || isApiRoutePath(pathname)) {
    response.writeHead(statusCode, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      JSON.stringify({
        statusCode: errorPayload.statusCode,
        statusMessage: errorPayload.statusMessage,
        ...(errorPayload.message ? { message: errorPayload.message } : {}),
      }),
    );
    return;
  }

  try {
    const manifest =
      loadedManifest ?? (await importManifest(options.outDir, options.dev));
    if (manifest.errorComponent) {
      const rendered = await renderApp({
        app: manifest.app,
        page: manifest.errorComponent,
        pageProps: {
          error: errorPayload,
        },
        error: errorPayload,
        dev: options.dev,
        route: {
          path: statusCode === 404 ? "/404" : "/500",
          params: {},
          query: {},
        },
        components: manifest.components,
        layouts: manifest.layouts,
        modules: manifest.modules,
        vueIslands: manifest.vueIslands,
        vueIslandRenderers: manifest.vueIslandRenderers,
        vueIslandCss: manifest.vueIslandCss,
        runtimeConfig: manifest.runtimeConfig,
        appHead: manifest.appHead,
        plugins: resolveManifestPlugins(manifest),
        requestHeaders,
      });
      response.writeHead(statusCode, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store, no-cache, must-revalidate",
      });
      const normalizedRendered = withPrioritizedHeadImagePreloads(rendered);
      response.end(
        promoteDocumentImagePreloads(
          renderDocument(normalizedRendered, statusMessage, {
            devReload: options.dev,
            runtimeClientSrc: options.dev ? null : manifest.runtimeClientSrc,
            vueIslandCss: manifest.vueIslandCss,
          }),
        ),
      );
      return;
    }
  } catch {
    // The app's error component could not render, so the framework's own answer below stands in for it.
  }

  // The page below is for a client that asked for a page. One that did not keeps the single line of text it has always
  // got: a script reading the body of a failed request should not be handed a document, and before the page existed this
  // path answered text/plain. See wantsHtmlErrorPage for what counts as asking.
  if (!wantsHtmlErrorPage(requestHeaders)) {
    response.writeHead(statusCode, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store, no-cache, must-revalidate",
    });
    response.end(createPlainErrorBody(errorPayload, options.dev));
    return;
  }

  // An app with no error.vue gets the framework's own page rather than one line of text. A fresh scaffold has no error
  // page, so this is what a mistyped URL meets first, and it has to look like a page: the status, the reason phrase,
  // the message a 4xx is allowed to show, and a way back. Self-contained - one style block, no script and no external
  // asset - so a strict CSP has nothing to block and a deploy has nothing to fetch.
  response.writeHead(statusCode, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store, no-cache, must-revalidate",
  });
  response.end(createDefaultErrorPageHtml(errorPayload, options.dev));
}

async function serveHealthCheck(
  response: ServerResponse,
  options: {
    appRoot: string;
    outDir: string;
    dev: boolean;
    buildOptions: BuildOptions;
    vite?: ViteDevServer;
  },
): Promise<void> {
  if (options.dev) {
    await ensureDevBuild(
      options.appRoot,
      options.outDir,
      options.buildOptions,
      options.vite,
    );
  }

  const manifest = JSON.parse(
    await readFile(path.join(options.outDir, "manifest.json"), "utf8"),
  ) as {
    routes?: unknown[];
    serverMiddleware?: unknown[];
    serverHandlers?: unknown[];
    routeRules?: Record<string, unknown>;
    features?: BuildOptions;
  };
  const body = {
    status: "ok",
    framework: "resux",
    mode: options.dev ? "dev" : "production",
    counts: {
      routes: manifest.routes?.length ?? 0,
      serverMiddleware: manifest.serverMiddleware?.length ?? 0,
      serverHandlers: manifest.serverHandlers?.length ?? 0,
      routeRules: Object.keys(manifest.routeRules ?? {}).length,
    },
    features: {
      vite: manifest.features?.vite ?? (options.dev ? "dev" : "build"),
      server: manifest.features?.server ?? (options.dev ? "modules" : "bundle"),
    },
  };

  response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

// The path prefix server/api is mounted at.
function isApiRoutePath(pathname: string | undefined): boolean {
  if (!pathname) {
    return false;
  }
  return pathname === "/api" || pathname.startsWith("/api/");
}

function createErrorPayload(
  error: unknown,
  statusCode: number,
  statusMessage: string,
  dev: boolean,
): ResuxError & { statusCode: number; statusMessage: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  // A page that threw createError({ statusMessage: "Record not found" }) wrote that on purpose, so it reaches the error
  // page. The reason phrase for the status code stays the fallback for a page that threw nothing but a status.
  const thrownStatusMessage = (error as { statusMessage?: unknown } | null | undefined)?.statusMessage;
  const resolvedStatusMessage = typeof thrownStatusMessage === "string" && thrownStatusMessage.trim()
    ? thrownStatusMessage.trim()
    : statusMessage;
  // A server error's message is not the visitor's business: it can carry a secret, an internal path or a dependency's
  // internals, and guide/app-shell-errors.md promises a safer production response. The message is kept for a 4xx (a
  // page that threw createError({ statusCode: 404, message: "No product 9" }) wrote it for the visitor), and for any
  // status while an explicit development or debug switch is on.
  const showMessage = statusCode < 500 || errorDebugEnabled(dev);
  const payload: ResuxError & { statusCode: number; statusMessage: string; message: string } = {
    statusCode,
    statusMessage: resolvedStatusMessage,
    message: showMessage ? message : "",
    name: error instanceof Error ? error.name : "Error",
  };

  if (dev && error instanceof Error) {
    payload.stack = error.stack;
    if ("cause" in error && error.cause) {
      (payload as { cause?: unknown }).cause = serializeErrorCause(error.cause);
    }
  }

  return payload;
}

function serializeErrorCause(cause: unknown): unknown {
  if (cause instanceof Error) {
    return {
      name: cause.name,
      message: cause.message,
      stack: cause.stack,
    };
  }

  return cause;
}

/**
 * The page an app without error.vue gets for a 404, a 500 or a refused navigation.
 *
 * The status and reason phrase are always shown. The message follows the same rule as the app's own error page: a 4xx
 * keeps the message it was written with, a 5xx shows the reason phrase instead, because a server error's text can carry
 * a secret, an internal path or a dependency's internals. Development keeps the stack.
 */
export function createDefaultErrorPageHtml(
  error: { statusCode: number; statusMessage: string; message: string; stack?: string },
  dev: boolean,
): string {
  const title = `${error.statusCode} ${error.statusMessage}`;
  const detail = error.message && error.message !== error.statusMessage
    ? `\n<p class="detail">${escapeHtmlText(error.message)}</p>`
    : "";
  const stack = dev && error.stack ? `\n<pre class="stack">${escapeHtmlText(error.stack)}</pre>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtmlText(title)}</title>
<style>
html, body { margin: 0; padding: 0; }
body { min-height: 100vh; display: grid; place-items: center; background: #f6f7f9; color: #16181d;
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
main { max-width: 34rem; padding: 2.5rem 1.5rem; text-align: center; }
h1 { margin: 0 0 0.25rem; font-size: 3rem; letter-spacing: -0.02em; }
p { margin: 0 0 0.75rem; line-height: 1.6; }
.reason { font-weight: 600; }
.detail { color: #4b5058; }
.stack { margin: 1.5rem 0 0; padding: 0.75rem; overflow-x: auto; text-align: left; font-size: 0.8125rem;
  background: #eceef2; border-radius: 6px; }
a { display: inline-block; margin-top: 1rem; color: inherit; font-weight: 600; text-underline-offset: 3px; }
@media (prefers-color-scheme: dark) {
  body { background: #0f1115; color: #e8eaef; }
  .detail { color: #a9afba; }
  .stack { background: #1b1e25; }
}
</style>
</head>
<body>
<main>
<h1>${escapeHtmlText(String(error.statusCode))}</h1>
<p class="reason">${escapeHtmlText(error.statusMessage)}</p>${detail}${stack}
<p><a href="/">Go to the home page</a></p>
</main>
</body>
</html>
`;
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function createPlainErrorBody(
  error: { statusCode: number; statusMessage: string; message: string; stack?: string },
  dev: boolean,
): string {
  if (error.statusCode === 404) {
    return "Not found";
  }

  if (dev && error.stack) {
    return error.stack;
  }

  // The same rule the error page follows: a server error shows its reason phrase, never the message it was thrown
  // with, unless an explicit development or debug switch is on.
  return error.statusCode >= 500 && !errorDebugEnabled(dev) ? error.statusMessage : error.message;
}

// The explicit switch that keeps diagnostics in a production response. Development always keeps them.
function errorDebugEnabled(dev: boolean): boolean {
  if (dev) {
    return true;
  }
  const value = process.env.RESUX_DEBUG_ERRORS;
  if (!value) {
    return false;
  }
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

// A request that asked for JSON gets a JSON error body rather than the HTML error page: a fetch to a page route or a
// typo'd API path that fails should not hand its caller HTML to parse.
// Whether the request accepts the framework's error page: it has to name text/html. A wildcard is not enough on
// purpose. curl, fetch and most SDKs send no Accept header or `*/*`, and those are exactly the clients the one line of
// text is kept for; a browser always names text/html. A `q=0` on text/html is a refusal, so it counts as not asking.
function wantsHtmlErrorPage(requestHeaders: Record<string, string> | undefined): boolean {
  const accept = requestHeaders?.accept?.toLowerCase();
  if (!accept) {
    return false;
  }
  return accept.split(",").some((entry) => {
    const [type, ...parameters] = entry.split(";").map((part) => part.trim());
    if (type !== "text/html") {
      return false;
    }
    const quality = parameters.find((parameter) => parameter.startsWith("q="));
    return quality ? Number.parseFloat(quality.slice(2)) > 0 : true;
  });
}

function wantsJsonErrorBody(requestHeaders: Record<string, string> | undefined): boolean {
  const accept = requestHeaders?.accept?.toLowerCase();
  if (!accept) {
    return false;
  }
  const json = accept.indexOf("application/json");
  if (json === -1) {
    return false;
  }
  const html = accept.indexOf("text/html");
  return html === -1 || json < html;
}

async function serveRoutePayload(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  options: {
    appRoot: string;
    outDir: string;
    dev: boolean;
    buildOptions: BuildOptions;
    vite?: ViteDevServer;
  },
  requestOrigin: string,
): Promise<void> {
  const targetPath = requestUrl.searchParams.get("path");

  if (!targetPath || !targetPath.startsWith("/") || targetPath.startsWith("//")) {
    response.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
    });
    response.end(
      JSON.stringify({
        error:
          "Route payload requests need a path query like /__resux/route?path=/post/42.",
      }),
    );
    return;
  }

  const targetUrl = new URL(targetPath, requestOrigin);
  if (options.dev) {
    await ensureDevBuild(
      options.appRoot,
      options.outDir,
      options.buildOptions,
      options.vite,
    );
  }
  const manifest = await importManifest(options.outDir, options.dev);
  const performanceModuleConfig = manifest.runtimeConfig?.public?.performanceModule;
  // Absent or not an object means no module was configured, and the documented default is no-store.
  const routePayloadNoStore =
    !performanceModuleConfig ||
    typeof performanceModuleConfig !== "object" ||
    Array.isArray(performanceModuleConfig)
      ? true
      : (performanceModuleConfig as Record<string, unknown>).routePayloadNoStore !== false;
  const routeRule = matchRouteRule(manifest.routeRules, targetUrl.pathname);

  if (routeRule?.redirect) {
    const redirect = normalizeRouteRuleRedirect(routeRule.redirect);
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
    });
    response.end(
      JSON.stringify({
        redirect: redirect.to,
        statusCode: redirect.statusCode,
      }),
    );
    return;
  }

  const rendered = await renderRoute(
    targetUrl,
    options,
    manifest,
    requestOrigin,
    request.headers["user-agent"],
    normalizeRequestHeaders(request.headers),
  );

  if (!rendered) {
    response.writeHead(404, {
      "content-type": "application/json; charset=utf-8",
    });
    response.end(JSON.stringify({ error: "Not found" }));
    return;
  }

  if ("type" in rendered && rendered.type === "redirect") {
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
    });
    response.end(
      JSON.stringify({
        redirect: rendered.to,
        statusCode: rendered.statusCode,
      }),
    );
    return;
  }

  if ("type" in rendered && rendered.type === "abort") {
    response.writeHead(rendered.statusCode, {
      "content-type": "application/json; charset=utf-8",
      ...(rendered.middlewareSelfRedirect ? { "cache-control": "no-store" } : {}),
    });
    response.end(JSON.stringify({ error: rendered.message }));
    return;
  }

  const normalizedRendered = withPrioritizedHeadImagePreloads(rendered);
  const payloadHeaders: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
  };
  // The performance module owns this decision. With routePayloadNoStore on (the default) the payload endpoint is
  // no-store. Turned off, the framework must not force it either: the generated config has no rule for this path, and
  // the catch-all page rule's no-store is dropped here so a developer's own rule for /__resux/route can stand.
  if (routePayloadNoStore) {
    payloadHeaders["cache-control"] = "no-store";
  } else {
    const inherited = response.getHeader("cache-control");
    if (typeof inherited === "string" && inherited.trim() === "no-store") {
      response.removeHeader("cache-control");
    }
  }
  response.writeHead(200, payloadHeaders);
  response.end(JSON.stringify({
    html: normalizedRendered.html,
    payload: normalizedRendered.payload,
    head: normalizedRendered.head,
  }));
}

type ResuxImageFit = "cover" | "contain" | "fill" | "inside" | "outside";

interface ResuxImageRequestOptions {
  width?: number;
  height?: number;
  quality?: number;
  format?: string;
  fit?: ResuxImageFit;
  extraModifiers?: Record<string, string>;
}

interface ResuxGeneratedImageCacheMetadata {
  version: 1;
  key: string;
  createdAt: number;
  expiresAt: number;
  originalSource: string;
  generatedPath: string;
  transform: {
    width?: number;
    height?: number;
    quality?: number;
    format?: string;
    fit?: ResuxImageFit;
    modifiers?: Record<string, string>;
  };
  sourceMtimeMs?: number;
  sourceSize?: number;
}

type SharpFactory = (
  input: Buffer | Uint8Array,
  options?: Record<string, unknown>,
) => {
  resize(options: {
    width?: number;
    height?: number;
    fit?: ResuxImageFit;
    withoutEnlargement?: boolean;
  }): unknown;
  toFormat(format: string, options?: Record<string, unknown>): unknown;
  toBuffer(): Promise<Buffer>;
};

const RESUX_IMAGE_SUPPORTED_FORMATS = new Set([
  "avif",
  "gif",
  "jpeg",
  "jpg",
  "png",
  "webp",
]);
let sharpFactoryPromise: Promise<SharpFactory | null> | null = null;
let sharpFactoryLoadError: string | null = null;
const RESUX_VIDEO_SUPPORTED_FORMATS = new Set([
  "mp4",
  "webm",
]);
let ffmpegBinaryPromise: Promise<string | null> | null = null;
let ffmpegBinaryLoadError: string | null = null;
let ffmpegTransformLastError: string | null = null;

interface ResuxVideoRequestOptions {
  format?: string;
  quality?: number;
}

interface ResuxGeneratedVideoCacheMetadata {
  version: 1;
  key: string;
  createdAt: number;
  expiresAt: number;
  originalSource: string;
  generatedPath: string;
  transform: {
    format?: string;
    quality?: number;
  };
  sourceMtimeMs?: number;
  sourceSize?: number;
}

function normalizeImageFormat(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (!RESUX_IMAGE_SUPPORTED_FORMATS.has(normalized)) {
    return undefined;
  }
  return normalized === "jpg" ? "jpeg" : normalized;
}

const RESUX_IMAGE_AVAILABLE_FORMATS = "webp, avif, png, jpeg, gif";
const RESUX_IMAGE_AVAILABLE_FITS = ["cover", "contain", "fill", "inside", "outside"];
const RESUX_IMAGE_WIDTH_RANGE = { min: 1, max: 8192 };
const RESUX_IMAGE_QUALITY_RANGE = { min: 1, max: 100 };
const RESUX_VIDEO_AVAILABLE_FORMATS = "mp4, webm";
const RESUX_VIDEO_ACCEPTED_PARAMETERS = "src (or url), f (or format), q (or quality), cache (or c)";

/**
 * Reserved media keys the video endpoint does not honour. It has no resize, crop or fallback path, so a request that
 * asks for one would otherwise answer 200 with bytes that ignore the parameter. Refused instead, so the answer cannot
 * claim a transform that did not happen.
 */
const RESUX_VIDEO_UNSUPPORTED_QUERY_KEYS = [
  "original",
  "fallback",
  "w",
  "width",
  "h",
  "height",
  "fit",
  "mode",
] as const;
const RESUX_VIDEO_QUALITY_RANGE = { min: 144, max: 4320 };
const RESUX_IMAGE_CACHE_ACCEPTED = "seconds (e.g. 86400), a duration (1h, 2d), or true/false";

const RESUX_MEDIA_RESERVED_QUERY_KEYS = [
  "src",
  "url",
  "original",
  "fallback",
  "w",
  "width",
  "h",
  "height",
  "q",
  "quality",
  "f",
  "format",
  "fit",
  "mode",
  "cache",
  "c",
];

/**
 * Reads a parameter that has more than one accepted name. A caller that supplies two different explicit values has
 * contradicted itself, so the request is refused instead of quietly keeping the first one.
 */
function readExplicitMediaParam(
  params: URLSearchParams,
  keys: string[],
): { raw?: string; error?: string } {
  const supplied: Array<{ key: string; raw: string }> = [];
  for (const key of keys) {
    const trimmed = (params.get(key) ?? "").trim();
    if (!trimmed) {
      continue;
    }
    supplied.push({ key, raw: trimmed });
  }
  if (supplied.length === 0) {
    return {};
  }
  const [first, ...rest] = supplied;
  for (const other of rest) {
    if (other.raw.toLowerCase() !== first.raw.toLowerCase()) {
      return {
        error:
          `Conflicting values for "${first.key}" ("${first.raw}") and "${other.key}" ("${other.raw}"). Provide only one.`,
      };
    }
  }
  return { raw: first.raw };
}

/**
 * A value the caller explicitly supplied is honoured exactly or refused. It is never clamped into range and never
 * replaced by a default: an answer that silently differs from the request claims a transform that did not happen.
 */
function resolveExplicitMediaInteger(
  params: URLSearchParams,
  keys: string[],
  label: string,
  min: number,
  max: number,
): { value?: number; error?: string } {
  const read = readExplicitMediaParam(params, keys);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  if (!/^\d+$/.test(read.raw)) {
    return { error: `${label} "${read.raw}" is not a number.` };
  }
  const parsed = Number.parseInt(read.raw, 10);
  if (parsed < min || parsed > max) {
    return { error: `${label} ${parsed} is out of range (${min}-${max}).` };
  }
  return { value: parsed };
}

function resolveRequestedImageFormat(
  params: URLSearchParams,
): { format?: string; error?: string } {
  const read = readExplicitMediaParam(params, ["f", "format"]);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  const format = normalizeImageFormat(read.raw);
  if (!format) {
    return {
      error: `Unsupported image format "${read.raw}". Available formats: ${RESUX_IMAGE_AVAILABLE_FORMATS}.`,
    };
  }
  return { format };
}

function resolveRequestedImageFit(
  params: URLSearchParams,
): { fit?: ResuxImageFit; error?: string } {
  const read = readExplicitMediaParam(params, ["fit", "mode"]);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  const fit = normalizeImageFit(read.raw);
  if (!fit) {
    return {
      error: `Unsupported fit "${read.raw}". Available fits: ${RESUX_IMAGE_AVAILABLE_FITS.join(", ")}.`,
    };
  }
  return { fit };
}

function resolveRequestedVideoFormat(
  params: URLSearchParams,
): { format?: string; error?: string } {
  const read = readExplicitMediaParam(params, ["f", "format"]);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  const format = normalizeVideoFormat(read.raw);
  if (!format) {
    return {
      error: `Unsupported video format "${read.raw}". Available formats: ${RESUX_VIDEO_AVAILABLE_FORMATS}.`,
    };
  }
  return { format };
}

function resolveRequestedVideoQuality(
  params: URLSearchParams,
): { value?: number; error?: string } {
  const read = readExplicitMediaParam(params, ["q", "quality"]);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  const numeric = read.raw.toLowerCase().endsWith("p") ? read.raw.slice(0, -1) : read.raw;
  if (!/^\d+$/.test(numeric)) {
    return { error: `Video quality "${read.raw}" is not a number.` };
  }
  const parsed = Number.parseInt(numeric, 10);
  if (parsed < RESUX_VIDEO_QUALITY_RANGE.min || parsed > RESUX_VIDEO_QUALITY_RANGE.max) {
    return {
      error:
        `Video quality ${parsed} is out of range (${RESUX_VIDEO_QUALITY_RANGE.min}-${RESUX_VIDEO_QUALITY_RANGE.max}).`,
    };
  }
  return { value: parsed };
}

function resolveRequestedImageCache(params: URLSearchParams): { error?: string } {
  const read = readExplicitMediaParam(params, ["cache", "c"]);
  if (read.error) {
    return { error: read.error };
  }
  if (read.raw === undefined) {
    return {};
  }
  const normalized = read.raw.toLowerCase();
  if (["false", "0", "off", "no", "true", "1", "yes", "on"].includes(normalized)) {
    return {};
  }
  const numeric = Number(normalized);
  if (Number.isFinite(numeric) && numeric > 0) {
    return {};
  }
  if (/^\d+\s*(s|m|h|d|w)$/.test(normalized)) {
    return {};
  }
  return { error: `Unsupported cache value "${read.raw}". Use ${RESUX_IMAGE_CACHE_ACCEPTED}.` };
}

/**
 * A query key one keystroke away from a reserved key is a misspelling of that key rather than a modifier: the caller
 * meant to set something and the request would otherwise ignore it. Genuinely unknown keys stay pass-through modifiers.
 */
function findMisspelledMediaKey(params: URLSearchParams, label: string): string | undefined {
  for (const key of params.keys()) {
    const normalized = key.trim().toLowerCase();
    if (RESUX_MEDIA_RESERVED_QUERY_KEYS.includes(normalized) || normalized.length < 4) {
      continue;
    }
    const suggestion = RESUX_MEDIA_RESERVED_QUERY_KEYS.find(
      (candidate) => candidate.length >= 4 && isOneEditApart(normalized, candidate),
    );
    if (suggestion) {
      return `Unknown ${label} parameter "${key}". Did you mean "${suggestion}"?`;
    }
  }
  return undefined;
}

function resolveImageTransformQuery(
  params: URLSearchParams,
): { options?: ResuxImageRequestOptions; error?: string } {
  const typo = findMisspelledMediaKey(params, "image");
  if (typo) {
    return { error: typo };
  }
  const width = resolveExplicitMediaInteger(
    params,
    ["w", "width"],
    "Image width",
    RESUX_IMAGE_WIDTH_RANGE.min,
    RESUX_IMAGE_WIDTH_RANGE.max,
  );
  const height = resolveExplicitMediaInteger(
    params,
    ["h", "height"],
    "Image height",
    RESUX_IMAGE_WIDTH_RANGE.min,
    RESUX_IMAGE_WIDTH_RANGE.max,
  );
  const quality = resolveExplicitMediaInteger(
    params,
    ["q", "quality"],
    "Image quality",
    RESUX_IMAGE_QUALITY_RANGE.min,
    RESUX_IMAGE_QUALITY_RANGE.max,
  );
  const format = resolveRequestedImageFormat(params);
  const fit = resolveRequestedImageFit(params);
  const cache = resolveRequestedImageCache(params);
  for (const resolved of [width, height, quality, format, fit, cache]) {
    if (resolved.error) {
      return { error: resolved.error };
    }
  }
  return {
    options: {
      width: width.value,
      height: height.value,
      quality: quality.value,
      format: format.format,
      fit: fit.fit,
      extraModifiers: parseImageExtraModifiers(params),
    },
  };
}

function resolveVideoTransformQuery(
  params: URLSearchParams,
): { options?: ResuxVideoRequestOptions; error?: string } {
  const typo = findMisspelledMediaKey(params, "video");
  if (typo) {
    return { error: typo };
  }
  const unsupported = RESUX_VIDEO_UNSUPPORTED_QUERY_KEYS.find(
    (key) => (params.get(key) ?? "").trim() !== "",
  );
  if (unsupported) {
    return {
      error: `Unsupported video parameter "${unsupported}". Accepted parameters: ${RESUX_VIDEO_ACCEPTED_PARAMETERS}.`,
    };
  }
  const format = resolveRequestedVideoFormat(params);
  if (format.error) {
    return { error: format.error };
  }
  const quality = resolveRequestedVideoQuality(params);
  if (quality.error) {
    return { error: quality.error };
  }
  return { options: { format: format.format, quality: quality.value } };
}

function normalizeImageFit(value: string | null): ResuxImageFit | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "cover"
    || normalized === "contain"
    || normalized === "fill"
    || normalized === "inside"
    || normalized === "outside"
  ) {
    return normalized;
  }
  return undefined;
}

function parseFormatFromContentType(
  contentType: string | null,
): string | undefined {
  if (!contentType) {
    return undefined;
  }
  const normalized = contentType.toLowerCase();
  if (normalized.includes("image/jpeg")) {
    return "jpeg";
  }
  if (normalized.includes("image/png")) {
    return "png";
  }
  if (normalized.includes("image/webp")) {
    return "webp";
  }
  if (normalized.includes("image/avif")) {
    return "avif";
  }
  if (normalized.includes("image/gif")) {
    return "gif";
  }
  return undefined;
}

function mimeTypeFromImageFormat(format: string): string {
  if (format === "jpeg") {
    return "image/jpeg";
  }
  return `image/${format}`;
}

function normalizeVideoFormat(value: string | null): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === "video/mp4" || normalized === "mp4") {
    return "mp4";
  }
  if (normalized === "video/webm" || normalized === "webm") {
    return "webm";
  }
  return undefined;
}

function inferVideoFormatFromSource(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().split(/[?#]/)[0] ?? "";
  if (!normalized) {
    return undefined;
  }
  if (normalized.endsWith(".mp4") || normalized.endsWith(".m4v")) {
    return "mp4";
  }
  if (normalized.endsWith(".webm")) {
    return "webm";
  }
  return undefined;
}

function mimeTypeFromVideoFormat(format: string): string {
  if (format === "mp4") {
    return "video/mp4";
  }
  if (format === "webm") {
    return "video/webm";
  }
  return "application/octet-stream";
}

function shouldTransformVideo(options: ResuxVideoRequestOptions): boolean {
  return Boolean(options.format || options.quality);
}

async function resolveFfmpegBinary(): Promise<string | null> {
  if (ffmpegBinaryPromise) {
    return ffmpegBinaryPromise;
  }

  ffmpegBinaryPromise = (async () => {
    const explicitPath = process.env.RESUX_FFMPEG_PATH || process.env.FFMPEG_PATH;
    const candidates = explicitPath ? [explicitPath, "ffmpeg"] : ["ffmpeg"];
    for (const candidate of candidates) {
      const isReady = await new Promise<boolean>((resolve) => {
        const child = spawn(candidate, ["-version"], {
          stdio: ["ignore", "ignore", "ignore"],
        });
        child.once("error", () => resolve(false));
        child.once("close", (code) => resolve(code === 0));
      });
      if (isReady) {
        ffmpegBinaryLoadError = null;
        return candidate;
      }
    }
    ffmpegBinaryLoadError =
      "Resux video transforms require ffmpeg in PATH or RESUX_FFMPEG_PATH.";
    return null;
  })();

  return ffmpegBinaryPromise;
}

function buildFfmpegVideoArgs(
  format: string,
  quality?: number,
): string[] {
  const args = [
    "-v",
    "error",
    "-i",
    "pipe:0",
  ];
  if (quality) {
    args.push("-vf", `scale=-2:${Math.round(quality)}`);
  }
  if (format === "webm") {
    args.push(
      "-c:v",
      "libvpx-vp9",
      "-b:v",
      "0",
      "-crf",
      "33",
      "-c:a",
      "libopus",
      "-f",
      "webm",
    );
  } else {
    args.push(
      "-c:v",
      "libx264",
      "-preset",
      "veryfast",
      "-movflags",
      "+faststart+frag_keyframe+empty_moov",
      "-c:a",
      "aac",
      "-f",
      "mp4",
    );
  }
  args.push("pipe:1");
  return args;
}

async function transformResuxVideo(
  source: Buffer,
  sourceHint: string,
  options: ResuxVideoRequestOptions,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (!shouldTransformVideo(options)) {
    return null;
  }

  const ffmpegBinary = await resolveFfmpegBinary();
  if (!ffmpegBinary) {
    return null;
  }

  const inputFormat = inferVideoFormatFromSource(sourceHint);
  const outputFormat = options.format ?? inputFormat ?? "mp4";
  if (!RESUX_VIDEO_SUPPORTED_FORMATS.has(outputFormat)) {
    ffmpegTransformLastError = `Unsupported output format "${outputFormat}".`;
    return null;
  }

  const args = buildFfmpegVideoArgs(outputFormat, options.quality);
  const transformed = await new Promise<Buffer | null>((resolve) => {
    const child = spawn(ffmpegBinary, args, {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer | string) => {
      stdoutChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr.on("data", (chunk: Buffer | string) => {
      stderrChunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.once("error", () => {
      resolve(null);
    });
    child.once("close", (code) => {
      if (code === 0) {
        resolve(Buffer.concat(stdoutChunks));
        return;
      }
      const stderr = Buffer.concat(stderrChunks).toString("utf8").trim();
      ffmpegTransformLastError = stderr || `ffmpeg exited with code ${code ?? -1}.`;
      resolve(null);
    });
    child.stdin.end(source);
  });

  if (!transformed || transformed.length === 0) {
    return null;
  }

  return {
    buffer: transformed,
    contentType: mimeTypeFromVideoFormat(outputFormat),
  };
}

function shouldTransformImage(options: ResuxImageRequestOptions): boolean {
  return Boolean(
    options.width
    || options.height
    || options.quality
    || options.format,
  );
}

function shouldConvertImageFormat(
  inputFormat: string | undefined,
  outputFormat: string | undefined,
): boolean {
  if (!outputFormat) {
    return false;
  }
  if (!inputFormat) {
    return true;
  }
  return inputFormat !== outputFormat;
}

function resolveResuxImageSource(
  rawSource: string,
  requestOrigin: string,
): URL | null {
  const source = rawSource.trim();
  if (!source) {
    return null;
  }
  if (source.startsWith("//")) {
    return null;
  }
  if (source.startsWith("/")) {
    return new URL(source, requestOrigin);
  }
  try {
    const parsed = new URL(source);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed;
    }
  } catch {
    // Ignore invalid absolute URLs.
  }
  return null;
}

async function loadSharpFactory(): Promise<SharpFactory | null> {
  if (sharpFactoryPromise) {
    return sharpFactoryPromise;
  }

  sharpFactoryPromise = (async () => {
    try {
      const sharpModule = await importRuntimeModule<typeof import("sharp")>("sharp");
      const factory = (sharpModule as { default?: unknown }).default
        ?? (sharpModule as unknown);
      sharpFactoryLoadError = null;
      return typeof factory === "function"
        ? (factory as SharpFactory)
        : null;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sharpFactoryLoadError =
        `Resux image transforms require "sharp" in the server runtime. (${message})`;
      return null;
    }
  })();

  return sharpFactoryPromise;
}

async function transformResuxImage(
  source: Buffer,
  contentType: string | null,
  options: ResuxImageRequestOptions,
): Promise<{ buffer: Buffer; contentType: string } | null> {
  if (!shouldTransformImage(options)) {
    return null;
  }

  const sharp = await loadSharpFactory();
  if (!sharp) {
    return null;
  }

  const inputFormat = parseFormatFromContentType(contentType);
  const outputFormat = options.format;
  const shouldConvertFormat = shouldConvertImageFormat(inputFormat, outputFormat);
  const shouldResize = Boolean(options.width || options.height);

  try {
    let pipeline: any = sharp(source, { failOn: "none" });

    if (options.width || options.height) {
      pipeline = pipeline.resize({
        ...(options.width ? { width: options.width } : {}),
        ...(options.height ? { height: options.height } : {}),
        fit: options.fit ?? "inside",
        withoutEnlargement: true,
      });
    }

    if (shouldConvertFormat) {
      const quality = normalizeImageQuality(options.quality);
      const formatOptions = quality ? { quality } : undefined;
      pipeline = pipeline.toFormat(outputFormat, formatOptions);
    } else if (Number.isFinite(options.quality)) {
      const quality = normalizeImageQuality(options.quality);
      if (quality && inputFormat && inputFormat !== "gif") {
        pipeline = pipeline.toFormat(inputFormat, { quality });
      }
    }

    const transformed = await pipeline.toBuffer();
    const declaredType = shouldConvertFormat && outputFormat
      ? mimeTypeFromImageFormat(outputFormat)
      : contentType ?? "application/octet-stream";
    return {
      buffer: transformed,
      contentType: contentTypeFromImageBytes(transformed) ?? declaredType,
    };
  } catch {
    return null;
  }
}

function normalizeImageQuality(quality: number | undefined): number | undefined {
  if (!Number.isFinite(quality)) {
    return undefined;
  }
  return Math.min(100, Math.max(1, Math.round(quality as number)));
}

const RESUX_IMAGE_RESERVED_QUERY_KEYS = new Set([
  "src",
  "url",
  "original",
  "w",
  "width",
  "h",
  "height",
  "q",
  "quality",
  "f",
  "format",
  "fit",
  "mode",
  "cache",
  "c",
]);

function parseImageExtraModifiers(
  searchParams: URLSearchParams,
): Record<string, string> {
  const modifiers: Record<string, string> = {};
  for (const [key, value] of searchParams.entries()) {
    if (RESUX_IMAGE_RESERVED_QUERY_KEYS.has(key)) {
      continue;
    }
    if (!value) {
      continue;
    }
    modifiers[key] = value;
  }
  return modifiers;
}

function parseImageCacheMaxAgeSeconds(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }

  const normalized = value.trim().toLowerCase();
  if (!normalized || normalized === "false" || normalized === "0" || normalized === "off" || normalized === "no") {
    return undefined;
  }
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on") {
    return 86400;
  }

  const directNumber = Number(normalized);
  if (Number.isFinite(directNumber) && directNumber > 0) {
    return Math.max(1, Math.round(directNumber));
  }

  const durationMatch = /^(\d+)\s*(s|m|h|d|w)$/.exec(normalized);
  if (!durationMatch) {
    return undefined;
  }
  const amount = Number(durationMatch[1]);
  if (!Number.isFinite(amount) || amount <= 0) {
    return undefined;
  }
  const unit = durationMatch[2];
  const multiplier =
    unit === "s" ? 1
      : unit === "m" ? 60
        : unit === "h" ? 3600
          : unit === "d" ? 86400
            : 604800;
  return Math.max(1, Math.round(amount * multiplier));
}

function inferImageExtensionFromSource(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith("data:")) {
    const mimeMatch = /^data:image\/([a-zA-Z0-9.+-]+);/i.exec(trimmed);
    if (!mimeMatch) {
      return undefined;
    }
    const normalized = mimeMatch[1].toLowerCase();
    return normalized === "jpg" ? "jpeg" : normalized;
  }
  const withoutQuery = trimmed.split(/[?#]/)[0];
  const dotIndex = withoutQuery.lastIndexOf(".");
  if (dotIndex < 0) {
    return undefined;
  }
  const extension = withoutQuery.slice(dotIndex + 1).toLowerCase();
  if (!extension) {
    return undefined;
  }
  return extension === "jpg" ? "jpeg" : extension;
}

function createImageTransformSignature(
  source: string,
  originalSource: string | undefined,
  format: string | undefined,
  options: ResuxImageRequestOptions,
): string {
  const entries: string[] = [`src=${source}`];
  if (originalSource) {
    entries.push(`original=${originalSource}`);
  }
  if (Number.isFinite(options.width) && options.width! > 0) {
    entries.push(`w=${Math.round(options.width!)}`);
  }
  if (Number.isFinite(options.height) && options.height! > 0) {
    entries.push(`h=${Math.round(options.height!)}`);
  }
  if (typeof options.fit === "string" && options.fit.length > 0) {
    entries.push(`fit=${options.fit}`);
  }
  if (format) {
    entries.push(`f=${format}`);
  }
  if (Number.isFinite(options.quality) && options.quality! > 0) {
    entries.push(`q=${Math.round(options.quality!)}`);
  }

  const extras = options.extraModifiers ?? {};
  for (const key of Object.keys(extras).sort(compareStrings)) {
    const value = extras[key];
    if (!value) {
      continue;
    }
    entries.push(`${key}=${value}`);
  }

  return entries.join("&");
}

function hashImageSignature(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function createGeneratedImageRoutePath(
  source: string,
  originalSource: string | undefined,
  format: string | undefined,
  options: ResuxImageRequestOptions,
): string {
  const extension =
    format
    ?? inferImageExtensionFromSource(source)
    ?? inferImageExtensionFromSource(originalSource)
    ?? "bin";
  const signature = createImageTransformSignature(source, originalSource, format, options);
  const digest = hashImageSignature(signature);
  return `/_resux/generated/images/${digest}.${extension}`;
}

function createVideoTransformSignature(
  source: string,
  format: string | undefined,
  quality: number | undefined,
): string {
  const entries: string[] = [`src=${source}`];
  if (format) {
    entries.push(`f=${format}`);
  }
  if (Number.isFinite(quality) && (quality as number) > 0) {
    entries.push(`q=${Math.round(quality as number)}`);
  }
  return entries.join("&");
}

function createGeneratedVideoRoutePath(
  source: string,
  format: string | undefined,
  quality: number | undefined,
): string {
  const extension = format ?? inferVideoFormatFromSource(source) ?? "mp4";
  const signature = createVideoTransformSignature(source, format, quality);
  const digest = hashImageSignature(signature);
  return `/_resux/generated/videos/${digest}.${extension}`;
}

function resolveGeneratedMediaDiskPath(
  appRoot: string,
  pathname: string,
  mediaDirectory: "images" | "videos",
): { filePath: string; relativePath: string } | null {
  const publicRoot = path.resolve(appRoot, "public");
  const generatedRoot = path.resolve(publicRoot, "_resux", "generated", mediaDirectory);
  const resolved = resolveRequestPathWithinBoundary(publicRoot, generatedRoot, pathname);
  return resolved
    ? { filePath: resolved, relativePath: decodeURIComponent(pathname) }
    : null;
}

function resolveGeneratedImageDiskPath(
  appRoot: string,
  pathname: string,
): { filePath: string; relativePath: string } | null {
  return resolveGeneratedMediaDiskPath(appRoot, pathname, "images");
}

function resolveGeneratedVideoDiskPath(
  appRoot: string,
  pathname: string,
): { filePath: string; relativePath: string } | null {
  return resolveGeneratedMediaDiskPath(appRoot, pathname, "videos");
}

function generatedMediaCacheTiming(
  now: number,
  cacheMaxAgeSeconds: number | undefined,
): { expiresAt: number; responseMaxAge: number } {
  const expiresAt = cacheMaxAgeSeconds
    ? now + (cacheMaxAgeSeconds * 1000)
    : now;
  return {
    expiresAt,
    responseMaxAge: cacheMaxAgeSeconds
      ? Math.max(1, Math.floor((expiresAt - now) / 1000))
      : 0,
  };
}

async function serveGeneratedMediaCacheHit(
  response: ServerResponse,
  method: string,
  filePath: string,
  expiresAt: number,
  now: number,
  requestedCacheHeader: string | undefined,
): Promise<void> {
  const remaining = Math.max(1, Math.floor((expiresAt - now) / 1000));
  response.writeHead(200, {
    "content-type": mimeType(filePath),
    "cache-control": requestedCacheHeader ?? `public, max-age=${remaining}`,
    "x-resux-cache": "hit",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(await readFile(filePath));
}

async function writeGeneratedMediaCache(
  appRoot: string,
  filePath: string,
  metadataPath: string,
  body: Buffer,
  metadata: ResuxGeneratedImageCacheMetadata | ResuxGeneratedVideoCacheMetadata,
): Promise<void> {
  const safeFilePath = await prepareSafeFileWriteWithinBoundary(appRoot, filePath);
  const safeMetadataPath = await prepareSafeFileWriteWithinBoundary(appRoot, metadataPath);
  await writeFile(safeFilePath, body);
  await writeFile(safeMetadataPath, `${JSON.stringify(metadata, null, 2)}\n`, "utf8");
}

async function tryServeGeneratedMediaCache(
  response: ServerResponse,
  method: string,
  filePath: string,
  cacheMaxAgeSeconds: number | undefined,
  metadata: { expiresAt: number } | null,
  isValid: () => boolean,
  now: number,
  requestedCacheHeader: string | undefined,
): Promise<boolean> {
  if (
    !cacheMaxAgeSeconds
    || !metadata
    || !(await exists(filePath))
    || !isValid()
  ) {
    return false;
  }
  await serveGeneratedMediaCacheHit(
    response,
    method,
    filePath,
    metadata.expiresAt,
    now,
    requestedCacheHeader,
  );
  return true;
}

async function respondWithGeneratedMedia(
  response: ServerResponse,
  method: string,
  appRoot: string,
  filePath: string,
  metadataPath: string,
  media: { body: Buffer; contentType: string },
  cacheMaxAgeSeconds: number | undefined,
  now: number,
  createMetadata: (
    expiresAt: number,
  ) => ResuxGeneratedImageCacheMetadata | ResuxGeneratedVideoCacheMetadata,
): Promise<void> {
  const { body, contentType } = media;
  const { expiresAt, responseMaxAge } = generatedMediaCacheTiming(
    now,
    cacheMaxAgeSeconds,
  );

  if (cacheMaxAgeSeconds) {
    await writeGeneratedMediaCache(
      appRoot,
      filePath,
      metadataPath,
      body,
      createMetadata(expiresAt),
    );
  }

  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": cacheMaxAgeSeconds
      ? `public, max-age=${responseMaxAge}`
      : "no-store",
    "x-resux-cache": cacheMaxAgeSeconds ? "miss" : "bypass",
    vary: "Accept",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(body);
}

async function serveGeneratedMediaCacheOrSource<TMetadata extends { expiresAt: number }>(
  response: ServerResponse,
  method: string,
  appRoot: string,
  filePath: string,
  metadataPath: string,
  cacheMaxAgeSeconds: number | undefined,
  now: number,
  requestedCacheHeader: string | undefined,
  readMetadata: () => Promise<TMetadata | null>,
  isMetadataValid: (metadata: TMetadata) => boolean,
  fetchMedia: () => Promise<{ body: Buffer; contentType: string } | null>,
  createMetadata: (
    expiresAt: number,
  ) => ResuxGeneratedImageCacheMetadata | ResuxGeneratedVideoCacheMetadata,
): Promise<void> {
  const metadata = await readMetadata();
  if (await tryServeGeneratedMediaCache(
    response,
    method,
    filePath,
    cacheMaxAgeSeconds,
    metadata,
    () => Boolean(metadata && isMetadataValid(metadata)),
    now,
    requestedCacheHeader,
  )) {
    return;
  }

  const media = await fetchMedia();
  if (!media) {
    return;
  }

  await respondWithGeneratedMedia(
    response,
    method,
    appRoot,
    filePath,
    metadataPath,
    media,
    cacheMaxAgeSeconds,
    now,
    createMetadata,
  );
}

async function readGeneratedImageMetadata(
  metadataPath: string,
): Promise<ResuxGeneratedImageCacheMetadata | null> {
  if (!(await exists(metadataPath))) {
    return null;
  }
  try {
    const payload = JSON.parse(await readFile(metadataPath, "utf8")) as ResuxGeneratedImageCacheMetadata;
    if (!payload || payload.version !== 1) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

async function readGeneratedVideoMetadata(
  metadataPath: string,
): Promise<ResuxGeneratedVideoCacheMetadata | null> {
  if (!(await exists(metadataPath))) {
    return null;
  }
  try {
    const payload = JSON.parse(await readFile(metadataPath, "utf8")) as ResuxGeneratedVideoCacheMetadata;
    if (!payload || payload.version !== 1) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function generatedImageMetadataValid(
  metadata: ResuxGeneratedImageCacheMetadata,
  key: string,
  now: number,
  sourceInfo: { mtimeMs: number; size: number } | null,
): boolean {
  if (!metadata || metadata.version !== 1) {
    return false;
  }
  if (metadata.key !== key) {
    return false;
  }
  if (!Number.isFinite(metadata.expiresAt) || metadata.expiresAt <= now) {
    return false;
  }
  if (sourceInfo) {
    if (metadata.sourceMtimeMs !== sourceInfo.mtimeMs) {
      return false;
    }
    if (metadata.sourceSize !== sourceInfo.size) {
      return false;
    }
  }
  return true;
}

function generatedVideoMetadataValid(
  metadata: ResuxGeneratedVideoCacheMetadata,
  key: string,
  now: number,
  sourceInfo: { mtimeMs: number; size: number } | null,
): boolean {
  if (!metadata || metadata.version !== 1) {
    return false;
  }
  if (metadata.key !== key) {
    return false;
  }
  if (!Number.isFinite(metadata.expiresAt) || metadata.expiresAt <= now) {
    return false;
  }
  if (sourceInfo) {
    if (metadata.sourceMtimeMs !== sourceInfo.mtimeMs) {
      return false;
    }
    if (metadata.sourceSize !== sourceInfo.size) {
      return false;
    }
  }
  return true;
}

async function resolveLocalSourceFileInfo(
  sourceUrl: URL,
  requestOrigin: string,
  appRoot: string,
): Promise<{ mtimeMs: number; size: number } | null> {
  const sameOrigin = sourceUrl.origin === requestOrigin;
  if (!sameOrigin || !sourceUrl.pathname.startsWith("/")) {
    return null;
  }

  const publicRoot = path.resolve(appRoot, "public");
  const resolved = resolveRequestPathWithinBoundary(publicRoot, publicRoot, sourceUrl.pathname);
  if (!resolved || !(await exists(resolved))) {
    return null;
  }
  if (!(await isRealPathWithinBoundary(publicRoot, resolved))) {
    return null;
  }
  const sourceStats = await stat(resolved);
  if (!sourceStats.isFile()) {
    return null;
  }
  return {
    mtimeMs: sourceStats.mtimeMs,
    size: sourceStats.size,
  };
}

async function serveResuxImage(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  serverOptions: { outDir: string; dev?: boolean },
): Promise<void> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(405, {
      "content-type": "text/plain; charset=utf-8",
      allow: "GET, HEAD",
    });
    response.end("Method Not Allowed");
    return;
  }

  const sourceParam =
    requestUrl.searchParams.get("src")
    ?? requestUrl.searchParams.get("url")
    ?? "";
  const originalSourceParam = requestUrl.searchParams.get("original") ?? "";
  const sourceCandidate = originalSourceParam.trim() || sourceParam;
  const sourceUrl = resolveResuxImageSource(sourceCandidate, requestOrigin);
  if (!sourceUrl) {
    respondMediaJsonError(
      response,
      400,
      'Image requests require "src" (or "url") with an absolute path or http(s) URL.',
    );
    return;
  }

  const resolvedQuery = resolveImageTransformQuery(requestUrl.searchParams);
  if (resolvedQuery.error) {
    respondMediaJsonError(response, 400, resolvedQuery.error);
    return;
  }
  const options = resolvedQuery.options!;

  const media = await fetchAndTransformImageSource(
    request,
    response,
    sourceUrl,
    requestOrigin,
    options,
    resolveResuxImageFallback(requestUrl.searchParams.get("fallback"), requestOrigin),
  );
  if (!media) {
    return;
  }
  const { body, contentType } = media;
  const cacheControl = resolveMediaCacheControlHeader(
    requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c"),
    shouldTransformImage(options),
    await readConfiguredMediaAssetMaxAge(serverOptions),
  );

  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": cacheControl,
    vary: "Accept",
  });

  if (method === "HEAD") {
    response.end();
    return;
  }

  response.end(body);
}

async function serveGeneratedResuxImage(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  appRoot: string,
): Promise<void> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(405, {
      "content-type": "text/plain; charset=utf-8",
      allow: "GET, HEAD",
    });
    response.end("Method Not Allowed");
    return;
  }

  const resolvedDiskPath = resolveGeneratedImageDiskPath(appRoot, requestUrl.pathname);
  if (!resolvedDiskPath) {
    response.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end("Not found");
    return;
  }
  const { filePath, relativePath } = resolvedDiskPath;
  const metadataPath = `${filePath}.meta.json`;

  const sourceParam =
    requestUrl.searchParams.get("src")
    ?? requestUrl.searchParams.get("url")
    ?? "";
  const originalSourceParam = requestUrl.searchParams.get("original") ?? "";
  const sourceCandidate = originalSourceParam.trim() || sourceParam;
  const cacheRaw = requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c");
  const cacheMaxAgeSeconds = parseImageCacheMaxAgeSeconds(cacheRaw);

  if (!sourceCandidate) {
    if (!(await exists(filePath))) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end("Not found");
      return;
    }

    response.writeHead(200, {
      "content-type": mimeType(filePath),
      "cache-control": "public, max-age=86400",
    });
    if (method === "HEAD") {
      response.end();
      return;
    }
    response.end(await readFile(filePath));
    return;
  }

  const sourceUrl = resolveResuxImageSource(sourceCandidate, requestOrigin);
  if (!sourceUrl) {
    response.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      JSON.stringify({
        error:
          'Generated image requests require "src" (or "url") with an absolute path or http(s) URL.',
      }),
    );
    return;
  }

  const resolvedQuery = resolveImageTransformQuery(requestUrl.searchParams);
  if (resolvedQuery.error) {
    respondMediaJsonError(response, 400, resolvedQuery.error);
    return;
  }
  const options = resolvedQuery.options!;

  const generatedRoutePath = createGeneratedImageRoutePath(
    sourceParam,
    originalSourceParam || undefined,
    options.format,
    options,
  );
  if (generatedRoutePath !== relativePath) {
    response.writeHead(404, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({ error: "Generated image URL is not valid for the provided transform." }));
    return;
  }

  const sourceInfo = await resolveLocalSourceFileInfo(sourceUrl, requestOrigin, appRoot);
  const cacheKey = hashImageSignature(
    createImageTransformSignature(
      sourceParam,
      originalSourceParam || undefined,
      options.format,
      options,
    ),
  );
  const now = Date.now();
  await serveGeneratedMediaCacheOrSource(
    response,
    method,
    appRoot,
    filePath,
    metadataPath,
    cacheMaxAgeSeconds,
    now,
    resolveRequestedMediaCacheHeader(cacheRaw),
    () => readGeneratedImageMetadata(metadataPath),
    (metadata) => generatedImageMetadataValid(metadata, cacheKey, now, sourceInfo),
    () => fetchAndTransformImageSource(
      request,
      response,
      sourceUrl,
      requestOrigin,
      options,
      resolveResuxImageFallback(requestUrl.searchParams.get("fallback"), requestOrigin),
    ),
    (expiresAt): ResuxGeneratedImageCacheMetadata => ({
      version: 1,
      key: cacheKey,
      createdAt: now,
      expiresAt,
      originalSource: sourceCandidate,
      generatedPath: relativePath,
      transform: {
        ...(options.width ? { width: options.width } : {}),
        ...(options.height ? { height: options.height } : {}),
        ...(options.quality ? { quality: options.quality } : {}),
        ...(options.format ? { format: options.format } : {}),
        ...(options.fit ? { fit: options.fit } : {}),
        ...(options.extraModifiers && Object.keys(options.extraModifiers).length > 0
          ? { modifiers: options.extraModifiers }
          : {}),
      },
      ...(sourceInfo ? { sourceMtimeMs: sourceInfo.mtimeMs, sourceSize: sourceInfo.size } : {}),
    }),
  );
}

async function serveResuxVideo(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  serverOptions: { outDir: string; dev?: boolean },
): Promise<void> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(405, {
      "content-type": "text/plain; charset=utf-8",
      allow: "GET, HEAD",
    });
    response.end("Method Not Allowed");
    return;
  }

  const sourceParam =
    requestUrl.searchParams.get("src")
    ?? requestUrl.searchParams.get("url")
    ?? "";
  const sourceUrl = resolveResuxImageSource(sourceParam, requestOrigin);
  if (!sourceUrl) {
    respondMediaJsonError(
      response,
      400,
      'Video requests require "src" (or "url") with an absolute path or http(s) URL.',
    );
    return;
  }

  const resolvedQuery = resolveVideoTransformQuery(requestUrl.searchParams);
  if (resolvedQuery.error) {
    respondMediaJsonError(response, 400, resolvedQuery.error);
    return;
  }
  const options = resolvedQuery.options!;

  const media = await fetchAndTransformVideoSource(
    request,
    response,
    sourceUrl,
    requestOrigin,
    options,
    sourceParam || sourceUrl.pathname,
  );
  if (!media) {
    return;
  }
  const { body, contentType } = media;
  const cacheControl = resolveMediaCacheControlHeader(
    requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c"),
    shouldTransformVideo(options),
    await readConfiguredMediaAssetMaxAge(serverOptions),
  );

  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": cacheControl,
    vary: "Accept",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(body);
}

async function serveGeneratedResuxVideo(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  appRoot: string,
): Promise<void> {
  const method = request.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    response.writeHead(405, {
      "content-type": "text/plain; charset=utf-8",
      allow: "GET, HEAD",
    });
    response.end("Method Not Allowed");
    return;
  }

  const resolvedDiskPath = resolveGeneratedVideoDiskPath(appRoot, requestUrl.pathname);
  if (!resolvedDiskPath) {
    response.writeHead(404, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end("Not found");
    return;
  }
  const { filePath, relativePath } = resolvedDiskPath;
  const metadataPath = `${filePath}.meta.json`;

  const sourceParam =
    requestUrl.searchParams.get("src")
    ?? requestUrl.searchParams.get("url")
    ?? "";
  const sourceCandidate = sourceParam.trim();
  const cacheRaw = requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c");
  const cacheMaxAgeSeconds = parseImageCacheMaxAgeSeconds(cacheRaw);

  if (!sourceCandidate) {
    if (!(await exists(filePath))) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "content-type": mimeType(filePath),
      "cache-control": "public, max-age=86400",
    });
    if (method === "HEAD") {
      response.end();
      return;
    }
    response.end(await readFile(filePath));
    return;
  }

  const sourceUrl = resolveResuxImageSource(sourceCandidate, requestOrigin);
  if (!sourceUrl) {
    response.writeHead(400, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(
      JSON.stringify({
        error:
          'Generated video requests require "src" (or "url") with an absolute path or http(s) URL.',
      }),
    );
    return;
  }

  const resolvedQuery = resolveVideoTransformQuery(requestUrl.searchParams);
  if (resolvedQuery.error) {
    respondMediaJsonError(response, 400, resolvedQuery.error);
    return;
  }
  const options = resolvedQuery.options!;

  const generatedRoutePath = createGeneratedVideoRoutePath(
    sourceParam,
    options.format,
    options.quality,
  );
  if (generatedRoutePath !== relativePath) {
    response.writeHead(404, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({ error: "Generated video URL is not valid for the provided transform." }));
    return;
  }

  const sourceInfo = await resolveLocalSourceFileInfo(sourceUrl, requestOrigin, appRoot);
  const cacheKey = hashImageSignature(
    createVideoTransformSignature(sourceParam, options.format, options.quality),
  );
  const now = Date.now();
  await serveGeneratedMediaCacheOrSource(
    response,
    method,
    appRoot,
    filePath,
    metadataPath,
    cacheMaxAgeSeconds,
    now,
    resolveRequestedMediaCacheHeader(cacheRaw),
    () => readGeneratedVideoMetadata(metadataPath),
    (metadata) => generatedVideoMetadataValid(metadata, cacheKey, now, sourceInfo),
    () => fetchAndTransformVideoSource(
      request,
      response,
      sourceUrl,
      requestOrigin,
      options,
      sourceParam || sourceUrl.pathname,
    ),
    (expiresAt): ResuxGeneratedVideoCacheMetadata => ({
      version: 1,
      key: cacheKey,
      createdAt: now,
      expiresAt,
      originalSource: sourceCandidate,
      generatedPath: relativePath,
      transform: {
        ...(options.format ? { format: options.format } : {}),
        ...(options.quality ? { quality: options.quality } : {}),
      },
      ...(sourceInfo ? { sourceMtimeMs: sourceInfo.mtimeMs, sourceSize: sourceInfo.size } : {}),
    }),
  );
}

function applyDefaultSecurityHeaders(
  response: ServerResponse,
  enabled: boolean,
): void {
  if (!enabled) {
    return;
  }

  setHeaderIfUnset(response, "x-content-type-options", "nosniff");
  setHeaderIfUnset(
    response,
    "referrer-policy",
    "strict-origin-when-cross-origin",
  );
  setHeaderIfUnset(response, "x-frame-options", "SAMEORIGIN");
  setHeaderIfUnset(response, "cross-origin-opener-policy", "same-origin");
  setHeaderIfUnset(
    response,
    "permissions-policy",
    "camera=(), microphone=(), geolocation=()",
  );
}

function setHeaderIfUnset(
  response: ServerResponse,
  name: string,
  value: string,
): void {
  if (!response.hasHeader(name)) {
    response.setHeader(name, value);
  }
}

async function renderRoute(
  requestUrl: URL,
  options: {
    appRoot: string;
    outDir: string;
    dev: boolean;
    buildOptions: BuildOptions;
    vite?: ViteDevServer;
  },
  loadedManifest?: LoadedManifest,
  requestOrigin?: string,
  userAgent?: string,
  requestHeaders?: Record<string, string>,
): Promise<RenderRouteOutcome> {
  if (options.dev && !loadedManifest) {
    await ensureDevBuild(
      options.appRoot,
      options.outDir,
      options.buildOptions,
      options.vite,
    );
  }

  const manifest =
    loadedManifest ?? (await importManifest(options.outDir, options.dev));
  const matched = manifest.matchRoute(requestUrl.pathname);

  if (!matched) {
    return null;
  }

  const routeContext: RouteContext = {
    path: requestUrl.pathname,
    params: matched.params,
    query: readQuery(requestUrl),
    origin: requestOrigin ?? requestUrl.origin,
    userAgent,
  };
  const middlewareResult = await runRouteMiddleware(
    manifest,
    routeContext,
    matched.route.meta,
  );

  if (middlewareResult) {
    if (middlewareResult.type === "redirect") {
      if (redirectRepeatsRequest(requestUrl, middlewareResult.to)) {
        const message = "Route middleware redirected to the same URL. Change the middleware redirect target.";
        console.warn(`[resux] ${message} Path: ${requestUrl.pathname}`);
        return { type: "abort", statusCode: 508, message, middlewareSelfRedirect: true };
      }
      await warnOnMiddlewareRedirectLoop(manifest, requestUrl, middlewareResult.to, options.dev);
    }
    return middlewareResult;
  }

  const rendered = await renderApp({
    app: manifest.app,
    page: matched.route.component,
    pageMeta: matched.route.meta,
    route: routeContext,
    components: manifest.components,
    layouts: manifest.layouts,
    modules: manifest.modules,
    vueIslands: manifest.vueIslands,
    vueIslandRenderers: manifest.vueIslandRenderers,
    vueIslandCss: manifest.vueIslandCss,
    runtimeConfig: manifest.runtimeConfig,
    appHead: manifest.appHead,
    appSnapshot: manifest.appSnapshot,
    plugins: resolveManifestPlugins(manifest),
    dev: options.dev,
    requestHeaders,
  });

  rendered.payload.pageMeta = matched.route.meta ?? {};
  rendered.payload.plugins = manifest.clientPlugins ?? [];
  rendered.payload.middleware = manifest.clientMiddleware ?? [];
  return rendered;
}

function resolveManifestPlugins(manifest: LoadedManifest): ResuxPlugin[] {
  return manifest.resuxPlugins ?? manifest.plugins ?? [];
}

const MIDDLEWARE_REDIRECT_CHAIN_LIMIT = 10;
function redirectRepeatsRequest(requestUrl: URL, target: string): boolean {
  try {
    const next = new URL(target, requestUrl);
    // Fragments never reach the server; query changes can make the next request succeed.
    return next.origin === requestUrl.origin && next.pathname === requestUrl.pathname && next.search === requestUrl.search;
  } catch {
    return false;
  }
}

const checkedMiddlewareRedirectStarts = new Set<string>();

/**
 * A page middleware that redirects to a page whose middleware redirects back is a loop the browser ends with its own
 * "redirected you too many times" page. Following the chain means running the middleware again for each page it points
 * at, so this is a development check only: a page can rely on its middleware running exactly once per navigation for
 * auth, cookies and counters, and a production server keeps that contract and answers the plain redirect.
 */
export async function warnOnMiddlewareRedirectLoop(
  manifest: LoadedManifest,
  requestUrl: URL,
  firstTarget: string,
  dev: boolean,
): Promise<void> {
  if (!dev || checkedMiddlewareRedirectStarts.has(requestUrl.pathname)) {
    return;
  }
  checkedMiddlewareRedirectStarts.add(requestUrl.pathname);
  const chain = [requestUrl.pathname];
  let target = firstTarget;
  try {
    for (let hop = 0; hop < MIDDLEWARE_REDIRECT_CHAIN_LIMIT; hop += 1) {
      let next: URL;
      try {
        next = new URL(target, requestUrl.origin);
      } catch {
        return;
      }
      if (next.origin !== requestUrl.origin) {
        return;
      }
      chain.push(next.pathname);
      if (chain.indexOf(next.pathname) !== chain.length - 1) {
        console.warn(
          `[resux] Warning (development check): route middleware redirects in a loop: ${chain.join(" -> ")}. `
          + "The browser will stop with a too-many-redirects error. Change the middleware so one of these pages does not redirect back.",
        );
        return;
      }
      const matched = manifest.matchRoute(next.pathname);
      if (!matched) {
        return;
      }
      const result = await runRouteMiddleware(
        manifest,
        { path: next.pathname, params: matched.params, query: readQuery(next), origin: requestUrl.origin },
        matched.route.meta,
      );
      if (!result || result.type !== "redirect") {
        return;
      }
      target = result.to;
    }
    console.warn(
      `[resux] Warning (development check): route middleware redirects more than ${MIDDLEWARE_REDIRECT_CHAIN_LIMIT} times in a row: ${chain.join(" -> ")} ...`,
    );
  } catch {
    // Diagnosing a redirect must never change how the request is answered.
  }
}

async function runRouteMiddleware(
  manifest: LoadedManifest,
  to: RouteContext,
  pageMeta: PageMeta | undefined,
): Promise<RenderRedirect | RenderAbort | null> {
  const from: RouteContext = { path: "", params: {}, query: {} };
  const names = normalizeMiddlewareNames(pageMeta?.middleware);
  const available = manifest.middleware.filter((entry) => entry.mode !== "client");
  const selected = [
    ...available.filter((entry) => entry.global),
    ...names
      .map((name) =>
        available.find((entry) => entry.name === name),
      )
      .filter((entry): entry is LoadedRouteMiddlewareRecord => Boolean(entry)),
  ];
  const seen = new Set<string>();

  for (const entry of selected) {
    if (seen.has(entry.id)) {
      continue;
    }
    seen.add(entry.id);
    const result = (await entry.handler(to, from)) as RouteMiddlewareResult;
    const normalized = normalizeMiddlewareResult(result);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

async function runServerMiddleware(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  manifest: LoadedManifest,
  appRoot: string,
): Promise<boolean> {
  for (const entry of manifest.serverMiddleware ?? []) {
    const result = await entry.handler(
      createServerEvent(request, response, requestUrl, {}, manifest.runtimeConfig),
    );

    if (response.writableEnded) {
      return true;
    }

    if (result === undefined || result === null) {
      continue;
    }

    if (await refuseBlockedServerResult(appRoot, requestUrl.pathname, response, result)) {
      return true;
    }

    await sendServerResult(response, result);
    return true;
  }

  return false;
}

function normalizeMiddlewareNames(value: unknown): string[] {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).map((name) => String(name));
}

function normalizeMiddlewareResult(
  result: RouteMiddlewareResult,
): RenderRedirect | RenderAbort | null {
  if (result === undefined || result === null) {
    return null;
  }

  if (result === false) {
    return { type: "abort", statusCode: 403, message: "Forbidden" };
  }

  if (typeof result === "string") {
    return { type: "redirect", to: result, statusCode: 302 };
  }

  if (
    typeof result === "object"
    && "redirect" in result
    && typeof (result as { redirect?: unknown }).redirect === "string"
  ) {
    return { type: "redirect", to: (result as { redirect: string }).redirect, statusCode: 302 };
  }

  if (
    typeof result === "object"
    && "redirect" in result
    && typeof (result as { redirect?: unknown }).redirect === "object"
    && (result as { redirect?: { to?: unknown } }).redirect
    && typeof (result as { redirect: { to: string; statusCode?: number } }).redirect.to === "string"
  ) {
    const redirect = (result as { redirect: { to: string; statusCode?: number; replace?: boolean; viewTransition?: boolean } }).redirect;
    return {
      type: "redirect",
      to: redirect.to,
      statusCode: redirect.statusCode ?? 302,
      ...(typeof redirect.replace === "boolean" ? { replace: redirect.replace } : {}),
      ...(typeof redirect.viewTransition === "boolean" ? { viewTransition: redirect.viewTransition } : {}),
    };
  }

  if (typeof result === "object" && "type" in result && result.type === "redirect") {
    const redirect = result as { type: "redirect"; to: string; statusCode?: number; replace?: boolean; viewTransition?: boolean };
    return {
      type: "redirect",
      to: redirect.to,
      statusCode: redirect.statusCode ?? 302,
      ...(typeof redirect.replace === "boolean" ? { replace: redirect.replace } : {}),
      ...(typeof redirect.viewTransition === "boolean" ? { viewTransition: redirect.viewTransition } : {}),
    };
  }

  if (typeof result === "object" && "type" in result && result.type === "abort") {
    const abort = result as { type: "abort"; message?: string; statusCode?: number };
    return {
      type: "abort",
      message: abort.message ?? resolveErrorStatusMessage(abort.statusCode ?? 403),
      statusCode: abort.statusCode ?? 403,
    };
  }

  return null;
}

function isPriorityImagePreloadLinkRecord(link: Record<string, string>): boolean {
  return (
    String(link.rel ?? "").trim().toLowerCase() === "preload"
    && String(link.as ?? "").trim().toLowerCase() === "image"
  );
}

function prioritizeHeadImagePreloads(head: HeadEntry | undefined): void {
  if (!head?.link || !head.link.length) {
    return;
  }

  const priorityLinks = head.link.filter((link) =>
    isPriorityImagePreloadLinkRecord(link)
  );
  if (!priorityLinks.length) {
    return;
  }

  const remainingLinks = head.link.filter((link) =>
    !isPriorityImagePreloadLinkRecord(link)
  );
  head.link = [...priorityLinks, ...remainingLinks];
}

function withPrioritizedHeadImagePreloads(result: RenderResult): RenderResult {
  const clonedHead = result.head
    ? {
      ...result.head,
      link: result.head.link ? [...result.head.link] : result.head.link,
    }
    : result.head;
  prioritizeHeadImagePreloads(clonedHead);
  if (clonedHead === result.head) {
    return result;
  }
  return {
    ...result,
    head: clonedHead,
  };
}

function promoteDocumentImagePreloads(html: string): string {
  const headStart = html.indexOf("<head>");
  const headEnd = html.indexOf("</head>");
  if (headStart === -1 || headEnd === -1 || headEnd <= headStart) {
    return html;
  }

  const headOpenEnd = headStart + "<head>".length;
  const headContent = html.slice(headOpenEnd, headEnd);
  const preloadPattern = /<link\b[^>]*\brel="preload"[^>]*\bas="image"[^>]*>/gi;
  const preloadTags = headContent.match(preloadPattern) ?? [];
  if (!preloadTags.length) {
    return html;
  }

  const headWithoutPreloads = headContent.replace(preloadPattern, "");
  const titleMatch = headWithoutPreloads.match(/<title\b[^>]*>[\s\S]*?<\/title>/i);
  let insertionPoint = 0;
  if (titleMatch) {
    insertionPoint = headWithoutPreloads.indexOf(titleMatch[0]) + titleMatch[0].length;
  } else {
    const metaMatches = [...headWithoutPreloads.matchAll(/<meta\b[^>]*>/gi)];
    for (const match of metaMatches) {
      const tag = match[0].toLowerCase();
      if (tag.includes("charset") || tag.includes("http-equiv") || tag.includes('name="viewport"') || tag.includes("name='viewport'")) {
        const endPos = (match.index ?? 0) + match[0].length;
        if (endPos > insertionPoint) {
          insertionPoint = endPos;
        }
      }
    }
  }
  const reorderedHeadContent =
    headWithoutPreloads.slice(0, insertionPoint)
    + preloadTags.join("")
    + headWithoutPreloads.slice(insertionPoint);

  return (
    html.slice(0, headOpenEnd)
    + reorderedHeadContent
    + html.slice(headEnd)
  );
}

function matchRouteRule(
  routeRules: Record<string, RouteRule> | undefined,
  pathname: string,
): RouteRule | null {
  if (!routeRules) {
    return null;
  }

  const matched = Object.entries(routeRules)
    .filter(([pattern]) => routeRuleMatches(pattern, pathname))
    .sort(([left], [right]) => routeRuleScore(right) - routeRuleScore(left))[0];

  return matched?.[1] ?? null;
}

function routeRuleMatches(pattern: string, pathname: string): boolean {
  if (pattern === pathname) {
    return true;
  }

  if (pattern.endsWith("/**")) {
    const prefix = pattern.slice(0, -3);
    return pathname === prefix || pathname.startsWith(`${prefix}/`);
  }

  if (!pattern.includes("*")) {
    return false;
  }

  const source = `^${pattern
    .split("**")
    .map((part) => part.split("*").map(escapeRegExp).join("[^/]*"))
    .join(".*")}$`;
  return new RegExp(source).test(pathname);
}

function routeRuleScore(pattern: string): number {
  return (
    pattern.replace(/\*/g, "").length * 10 - (pattern.match(/\*/g)?.length ?? 0)
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Every page and API response starts as no-store. A route rule that declares a cache (or a cache-control header)
// sets that header before this runs, so an app that asks for caching keeps it.
function applyDefaultNoStore(response: ServerResponse): void {
  if (!response.hasHeader("cache-control")) {
    response.setHeader("cache-control", "no-store");
  }
}

function applyRouteRuleHeaders(
  response: ServerResponse,
  rule: RouteRule | null,
): void {
  for (const [name, value] of Object.entries(rule?.headers ?? {})) {
    response.setHeader(name, value);
  }

  const cacheControl = routeRuleCacheControl(rule?.cache);
  if (cacheControl) {
    response.setHeader("cache-control", cacheControl);
  }

  applyCorsRule(response, rule?.cors);
}

function routeRuleCacheControl(
  cache: RouteRule["cache"] | undefined,
): string | null {
  if (cache === undefined) {
    return null;
  }
  if (cache === false) {
    return "no-store";
  }
  if (typeof cache === "string") {
    return cache;
  }

  const parts: string[] = [];
  if (Number.isFinite(cache.maxAge)) {
    parts.push(`public, max-age=${Math.floor(cache.maxAge!)}`);
  }
  if (Number.isFinite(cache.swr)) {
    parts.push(`stale-while-revalidate=${Math.floor(cache.swr!)}`);
  }
  return parts.join(", ") || null;
}

function applyCorsRule(
  response: ServerResponse,
  cors: RouteRule["cors"] | undefined,
): void {
  if (!cors) {
    return;
  }

  const config = cors === true ? {} : cors;
  response.setHeader("access-control-allow-origin", config.origin ?? "*");
  response.setHeader(
    "access-control-allow-methods",
    (
      config.methods ?? [
        "GET",
        "HEAD",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
      ]
    ).join(", "),
  );
  response.setHeader(
    "access-control-allow-headers",
    (config.headers ?? ["content-type", "authorization"]).join(", "),
  );
  if (config.credentials) {
    response.setHeader("access-control-allow-credentials", "true");
  }
}

function serveRouteRuleRedirect(
  response: ServerResponse,
  redirect: RouteRule["redirect"],
): void {
  const normalized = normalizeRouteRuleRedirect(redirect);
  response.writeHead(normalized.statusCode, { location: normalized.to });
  response.end();
}

function normalizeRouteRuleRedirect(redirect: RouteRule["redirect"]): {
  to: string;
  statusCode: number;
} {
  if (typeof redirect === "string") {
    return { to: redirect, statusCode: 307 };
  }

  return {
    to: redirect?.to ?? "/",
    statusCode: redirect?.statusCode ?? 307,
  };
}

async function serveServerHandler(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  manifest: LoadedManifest,
  routeRule: RouteRule | null,
  appRoot: string,
): Promise<boolean> {
  const matched = manifest.matchServerHandler?.(requestUrl.pathname, request.method);
  if (!matched) {
    return false;
  }

  if (
    routeRule?.halalScanBody &&
    request.method &&
    !["GET", "HEAD", "OPTIONS"].includes(request.method)
  ) {
    const rawBody = await readRawRequestBody(request);
    if (rawBody) {
      const bodyScan = await getHalalResponseScanner(appRoot).scanResponse({
        kind: "text",
        route: requestUrl.pathname,
        body: rawBody,
      });
      if (bodyScan.outcome === "refuse") {
        serveHalalRefusedResponse(response, "text", bodyScan);
        return true;
      }
    }
    // The scan consumed the stream; hand the buffered body to readBody.
    (request as unknown as Record<symbol, unknown>)[Symbol.for("resux.scannedRequestBody")] = rawBody;
  }

  let result: unknown;
  try {
    result = await matched.route.handler(
      createServerEvent(request, response, requestUrl, matched.params, manifest.runtimeConfig),
    );
  } catch (error) {
    const errorResponse = createServerHandlerErrorResponse(error);
    if (!errorResponse || response.headersSent || response.writableEnded) {
      throw error;
    }
    response.writeHead(errorResponse.statusCode, {
      "content-type": "application/json; charset=utf-8",
    });
    response.end(errorResponse.body);
    return true;
  }

  if (response.writableEnded) {
    return true;
  }

  if (await refuseBlockedServerResult(appRoot, requestUrl.pathname, response, result)) {
    return true;
  }

  await sendServerResult(response, result, routeRule?.statusCode ?? 200);
  return true;
}

async function readRawRequestBody(request: IncomingMessage): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  let raw = "";
  for await (const chunk of request) {
    raw += typeof chunk === "string" ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
  }
  raw += decoder.decode();
  return raw;
}

function extractScannableResultBody(result: unknown): { kind: "json" | "text"; body: string } | null {
  if (typeof result === "string") {
    return { kind: "text", body: result };
  }
  if (
    !result ||
    result instanceof Response ||
    isServerRedirectResult(result) ||
    isServerAbortResult(result)
  ) {
    return null;
  }
  try {
    return { kind: "json", body: JSON.stringify(result) };
  } catch {
    // sendServerResult fails on the same value and turns it into a 500.
    return null;
  }
}

async function refuseBlockedServerResult(
  appRoot: string,
  route: string,
  response: ServerResponse,
  result: unknown,
): Promise<boolean> {
  const scannable = extractScannableResultBody(result);
  if (!scannable || response.writableEnded || response.headersSent) {
    return false;
  }
  const verdict = await getHalalResponseScanner(appRoot).scanResponse({
    kind: scannable.kind,
    route,
    body: scannable.body,
  });
  if (verdict.outcome !== "refuse") {
    return false;
  }
  serveHalalRefusedResponse(response, scannable.kind, verdict);
  return true;
}

function serveHalalRefusedResponse(
  response: ServerResponse,
  kind: HalalResponseBodyKind,
  verdict: HalalResponseScanVerdict,
): void {
  if (response.headersSent || response.writableEnded) {
    return;
  }
  // The verdict says why the response was withheld, so the 451 can too: a body over the scan limit was never judged,
  // and saying it failed the halal check would accuse content nobody looked at.
  const formatted = formatHalalRefusal(kind, verdict.refusal);
  response.writeHead(451, { "cache-control": "no-store", "content-type": formatted.contentType });
  response.end(formatted.body);
}

function createServerEvent(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  params: Record<string, string>,
  runtimeConfig?: RuntimeConfig,
) {
  return {
    path: requestUrl.pathname,
    method: request.method ?? "GET",
    query: readQuery(requestUrl),
    params,
    context: runtimeConfig ? { resuxRuntimeConfig: runtimeConfig } : {},
    node: {
      req: request,
      res: response,
    },
  };
}

const RESPONSE_STATUS_SET = Symbol.for("resux.responseStatusSet");

async function sendServerResult(
  response: ServerResponse,
  result: unknown,
  statusCode = 200,
): Promise<void> {
  const statusWasSet = (response as unknown as Record<symbol, unknown>)[RESPONSE_STATUS_SET] === true;
  const effectiveStatus = statusWasSet ? response.statusCode : statusCode;
  if (result instanceof Response) {
    const headers: Record<string, string> = {};
    result.headers.forEach((value, key) => {
      headers[key] = value;
    });
    response.writeHead(result.status, headers);
    response.end(Buffer.from(await result.arrayBuffer()));
    return;
  }

  if (result === false) {
    response.writeHead(403, { "content-type": "text/plain; charset=utf-8" });
    response.end("Forbidden");
    return;
  }

  if (isServerRedirectResult(result)) {
    response.writeHead(result.statusCode ?? 302, { location: result.to });
    response.end();
    return;
  }

  if (isServerAbortResult(result)) {
    response.writeHead(result.statusCode ?? 403, {
      "content-type": "text/plain; charset=utf-8",
    });
    response.end(result.message ?? "Request aborted");
    return;
  }

  if (typeof result === "string") {
    response.writeHead(effectiveStatus, {
      "content-type": "text/plain; charset=utf-8",
    });
    response.end(result);
    return;
  }

  response.writeHead(effectiveStatus, {
    "content-type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(result ?? null));
}

function isServerRedirectResult(
  value: unknown,
): value is { type: "redirect"; to: string; statusCode?: number } {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "redirect" &&
    typeof (value as { to?: unknown }).to === "string",
  );
}

function isServerAbortResult(
  value: unknown,
): value is { type: "abort"; message?: string; statusCode?: number } {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "abort",
  );
}

// Nitro's own server answers a request for a static file with the precompressed copy `compressPublicAssets` wrote and
// sets content-encoding for it. The CLI's production server read the plain files from its own trees - `.resux/client`
// for `/__resux/**`, the app's `public/` and `assets/` for everything else - while the copies land only in the built
// public tree, so `npm run start` sent the runtime chunk as 185,878 B where a deploy sent 50,468.
const PRECOMPRESSED_ENCODINGS = [
  { encoding: "br", extension: ".br" },
  { encoding: "gzip", extension: ".gz" },
] as const;

/** An Accept-Encoding header as encoding to quality, with the wildcard kept under `*`. */
export function parseAcceptEncoding(header: string | string[] | undefined): Map<string, number> {
  const qualities = new Map<string, number>();
  const raw = Array.isArray(header) ? header.join(",") : (header ?? "");
  for (const part of raw.split(",")) {
    const [name, ...parameters] = part.split(";").map((value) => value.trim().toLowerCase());
    if (!name) {
      continue;
    }
    const parameter = parameters.find((entry) => entry.startsWith("q="));
    const quality = parameter ? Number.parseFloat(parameter.slice(2)) : 1;
    if (!Number.isFinite(quality)) {
      continue;
    }
    // A name repeated in one header means its last value, and a quality outside 0..1 is clamped rather than dropped.
    qualities.set(name, Math.min(Math.max(quality, 0), 1));
  }
  return qualities;
}

/**
 * The quality a client gives an encoding. The wildcard covers only the encodings the header does not name, so
 * `br;q=0, *` refuses brotli and accepts everything else - reading the wildcard as a default would hand that client a
 * body it cannot decode.
 */
export function encodingQuality(qualities: Map<string, number>, encoding: string): number {
  const explicit = qualities.get(encoding);
  if (explicit !== undefined) {
    return explicit;
  }
  return qualities.get("*") ?? 0;
}

/** Whether an Accept-Encoding header accepts an encoding at a quality above zero. */
export function acceptsEncoding(header: string | string[] | undefined, encoding: string): boolean {
  return encodingQuality(parseAcceptEncoding(header), encoding) > 0;
}

/**
 * The precompressed copy the build wrote for a static path, or null. The client's highest-quality available encoding
 * wins, so a client that says `gzip;q=1, br;q=0.5` gets gzip; a tie goes to brotli, the smaller of the two. A request
 * that carries a Range header gets the plain file, because a byte range is a range of the file on disk and an encoded
 * body has different offsets - the public-range plugin makes the same split on the Nitro side.
 */
export async function precompressedStaticAsset(
  publicRoot: string,
  pathname: string,
  acceptEncoding: string | string[] | undefined,
  rangeHeader: string | string[] | undefined,
): Promise<{ file: string; encoding: "br" | "gzip" } | null> {
  if (rangeHeader) {
    return null;
  }
  const assetPath = path.resolve(publicRoot, `.${pathname}`);
  if (!isPathWithinBoundary(publicRoot, assetPath)) {
    return null;
  }
  const qualities = parseAcceptEncoding(acceptEncoding);
  const available: Array<{ file: string; encoding: "br" | "gzip"; quality: number }> = [];
  for (const candidate of PRECOMPRESSED_ENCODINGS) {
    const quality = encodingQuality(qualities, candidate.encoding);
    if (quality <= 0) {
      continue;
    }
    const file = `${assetPath}${candidate.extension}`;
    if (await exists(file)) {
      available.push({ file, encoding: candidate.encoding, quality });
    }
  }
  if (available.length === 0) {
    return null;
  }
  // A stable sort, so equal qualities keep the candidate order and brotli wins a tie.
  available.sort((left, right) => right.quality - left.quality);
  const chosen = available[0];
  return { file: chosen.file, encoding: chosen.encoding };
}

async function servePublicFile(
  request: IncomingMessage,
  response: ServerResponse,
  appRoot: string,
  pathname: string,
  isDev = false,
): Promise<boolean> {
  const publicRoot = path.resolve(appRoot, "public");
  const candidates: Array<{ base: string; boundary: string }> = [
    { base: publicRoot, boundary: publicRoot },
  ];
  // Resux compiles `@/assets/*` imports (and the `css` config) to `/assets/*`
  // URLs, so also serve the app's assets/ directory as a static root. The
  // boundary check keeps this scoped to assets/ and blocks path traversal.
  if (pathname === "/assets" || pathname.startsWith("/assets/")) {
    candidates.push({ base: appRoot, boundary: path.resolve(appRoot, "assets") });
  }

  for (const { base, boundary } of candidates) {
    const resolved = resolveRequestPathWithinBoundary(base, boundary, pathname);
    if (!resolved || !(await exists(resolved))) {
      continue;
    }
    const fileStats = await stat(resolved);
    if (!fileStats.isFile()) {
      continue;
    }
    if (!(await isRealPathWithinBoundary(boundary, resolved))) {
      continue;
    }

    // nosniff is a default security header: handleRequest has already set it on the response unless the server was
    // started without security headers, so it is not forced here.
    const etag = `W/"${fileStats.size.toString(16)}-${fileStats.mtimeMs.toString(16)}"`;
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, {
        etag,
        // One etag covers the plain file and its precompressed copies, so a cache has to key on the encoding too.
        vary: "Accept-Encoding",
        "cache-control": isDev
          ? "no-cache"
          : ((response.getHeader("cache-control") as string) ?? "public, max-age=86400"),
      });
      response.end();
      return true;
    }

    const headers: Record<string, string> = {
      "content-type": mimeType(resolved),
      etag,
      vary: "Accept-Encoding",
    };

    if (!response.hasHeader("cache-control")) {
      headers["cache-control"] = isDev ? "no-cache" : "public, max-age=86400";
    }

    // A dev server reads sources the last build did not compress, so it keeps serving the plain file.
    const precompressed = isDev
      ? null
      : await precompressedStaticAsset(
          path.join(appRoot, ".output", "public"),
          pathname,
          request.headers["accept-encoding"],
          request.headers.range,
        );
    if (precompressed) {
      headers["content-encoding"] = precompressed.encoding;
    }

    response.writeHead(200, headers);
    response.end(await readFile(precompressed ? precompressed.file : resolved));
    return true;
  }
  return false;
}

function mimeType(file: string): string {
  const ext = path.extname(file).toLowerCase();
  const types: Record<string, string> = {
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".woff": "font/woff",
    ".ttf": "font/ttf",
    ".otf": "font/otf",
    ".eot": "application/vnd.ms-fontobject",
    ".wasm": "application/wasm",
    ".xml": "application/xml; charset=utf-8",
    ".map": "application/json; charset=utf-8",
  };
  return types[ext] ?? "application/octet-stream";
}

async function ensureDevBuild(
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  vite?: ViteDevServer,
): Promise<boolean> {
  const startedAtRevision = devBuildRevision;
  const sourceMtime = latestSourceMtime(appRoot, outDir);
  if (sourceMtime > devLastBuildSourceMtime) {
    devLastBuildSourceMtime = sourceMtime;
    devBuildDirty = true;
  }

  while (devBuildDirty || activeDevBuild) {
    if (!activeDevBuild) {
      devBuildDirty = false;
      activeDevBuild = runCompilerBuild(appRoot, outDir, {
        ...buildOptions,
        vite: "dev",
      })
        .then(async (buildResult) => {
          devBuildRevision++;
          vite?.moduleGraph.invalidateAll();
          await syncDevContributedVitePlugins(vite, buildResult);
        })
        .finally(() => {
          activeDevBuild = null;
        });
    }

    await activeDevBuild;
  }

  return devBuildRevision !== startedAtRevision;
}

function mergeContributedVitePlugins(existingPlugins: any[], contributedPlugins: any[]): any[] {
  const updated = [...existingPlugins];
  for (const plugin of contributedPlugins) {
    const pluginName = (plugin as { name?: string })?.name;
    const existingIdx = pluginName
      ? updated.findIndex((p: any) => p?.name === pluginName)
      : updated.indexOf(plugin);
    if (existingIdx === -1) {
      updated.push(plugin);
    } else {
      updated[existingIdx] = plugin;
    }
  }
  return updated;
}

async function syncDevContributedVitePlugins(
  vite: ViteDevServer | undefined,
  buildResult: { contributions?: { vitePlugins?: any[] } } | undefined,
): Promise<void> {
  const rawPlugins = buildResult?.contributions?.vitePlugins;
  if (!vite || !rawPlugins) {
    return;
  }
  const inlineConfig = (vite.config as any)?.inlineConfig;
  const currentPlugins: any[] = inlineConfig?.plugins ?? (vite.config as any)?.plugins ?? [];
  const contributedPlugins = rawPlugins.filter(Boolean);
  const hasNewOrChanged = contributedPlugins.some((p: any) => !currentPlugins.includes(p));
  if (!hasNewOrChanged) {
    return;
  }
  if (inlineConfig) {
    const basePlugins = Array.isArray(inlineConfig.plugins) ? inlineConfig.plugins : [];
    inlineConfig.plugins = mergeContributedVitePlugins(basePlugins, contributedPlugins);
  }
  if (typeof vite.restart === "function") {
    await vite.restart();
  }
}

function serveDevEvents(
  request: IncomingMessage,
  response: ServerResponse,
): void {
  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store, no-transform",
    connection: "keep-alive",
  });
  response.write("retry: 1000\n\n");
  devReloadClients.add(response);

  request.on("close", () => {
    devReloadClients.delete(response);
  });
}

function notifyDevReloadClients(eventName: "hmr" | "reload" = "hmr"): void {
  devReloadRevision++;
  const payload = JSON.stringify({ revision: devReloadRevision });

  for (const client of [...devReloadClients]) {
    if (client.destroyed || client.writableEnded) {
      devReloadClients.delete(client);
      continue;
    }

    try {
      client.write(`event: ${eventName}\ndata: ${payload}\n\n`);
    } catch {
      devReloadClients.delete(client);
    }
  }
}

async function serveViteResuxAsset(
  response: ServerResponse,
  vite: ViteDevServer,
  pathname: string,
  outDir: string,
): Promise<void> {
  if (pathname === "/__resux/runtime-client.mjs") {
    const source = `export * from "/runtime-client.mjs";\nimport "/runtime-client.mjs";\n`;
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(source);
    return;
  }

  if (pathname === "/__resux/client-enhancements.mjs") {
    const manifestFile = path.join(outDir, "vite-client", "client-enhancements.mjs");
    if (!(await exists(manifestFile))) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    const source = await readFile(manifestFile, "utf8");
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(source);
    return;
  }

  const viteUrl = resolveResuxViteAssetUrl(pathname);

  if (!viteUrl) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const transformed = await vite.transformRequest(viteUrl);

  if (!transformed) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  response.writeHead(200, {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(transformed.code);
}

async function serveViteMiddleware(
  request: IncomingMessage,
  response: ServerResponse,
  vite: ViteDevServer,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        resolve();
      }
    };

    response.once("finish", finish);
    vite.middlewares(request, response, (error?: unknown) => {
      response.off("finish", finish);

      if (settled) {
        return;
      }

      settled = true;

      if (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
        return;
      }

      resolve();
    });
  });
}

// Exported so the trace line --trace-build promises can be held by a test without starting a listener: the flag is a
// diagnostic, and the only thing it does is print, so what it prints is what has to be pinned.
export async function serveResuxAsset(
  request: IncomingMessage,
  response: ServerResponse,
  outDir: string,
  builtPublicRoot: string,
  pathname: string,
  options: { dev?: boolean } = {},
): Promise<void> {
  const relative = resolveResuxAssetPath(pathname);

  if (!relative) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const resolved = path.resolve(outDir, relative);
  const allowedRoot = path.resolve(outDir, "client");

  if (!isPathWithinBoundary(allowedRoot, resolved)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  if (!(await exists(resolved))) {
    if (process.env.RESUX_TRACE_BUILD === "1") {
      console.warn(
        `[resux:trace-build] asset missing for ${pathname} resolved to ${resolved}`,
      );
    }
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  if (!(await isRealPathWithinBoundary(allowedRoot, resolved))) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  const fileContents = await readFile(resolved);
  // Content-hashed runtime and chunk modules can be cached for as long as the performance module says; every other
  // /__resux/ path keeps a fixed file name across builds and must not be cached as immutable.
  const isHashedAsset = /^\/__resux\/(?:runtime|chunks|assets)\//.test(pathname);
  let cacheControl = "no-store";
  if (isHashedAsset) {
    let assetMaxAge = 31536000;
    try {
      const manifest = await importManifest(outDir, options.dev === true);
      const performanceModule = manifest.runtimeConfig?.public?.performanceModule;
      if (
        performanceModule &&
        typeof performanceModule === "object" &&
        !Array.isArray(performanceModule)
      ) {
        const configured = (performanceModule as Record<string, unknown>).assetMaxAge;
        if (typeof configured === "number" && Number.isFinite(configured) && configured >= 0) {
          assetMaxAge = Math.floor(configured);
        }
      }
    } catch {
      // A missing manifest keeps the documented default.
    }
    cacheControl = `public, max-age=${assetMaxAge}, immutable`;
  }
  const precompressed = options.dev
    ? null
    : await precompressedStaticAsset(
        builtPublicRoot,
        pathname,
        request.headers["accept-encoding"],
        request.headers.range,
      );
  response.writeHead(200, {
    "content-type": mimeType(resolved),
    "cache-control": cacheControl,
    vary: "Accept-Encoding",
    ...(precompressed ? { "content-encoding": precompressed.encoding } : {}),
  });
  response.end(precompressed ? await readFile(precompressed.file) : fileContents);
}

export function resolveResuxAssetPath(pathname: string): string | null {
  if (pathname === "/__resux/runtime-client.mjs") {
    return "client/runtime-client.mjs";
  }
  if (pathname === "/__resux/client-enhancements.mjs") {
    return "client/client-enhancements.mjs";
  }

  if (/^\/__resux\/runtime\/runtime-client\.[0-9a-f]{10}\.mjs$/.test(pathname)) {
    return pathname.replace(/^\/__resux\//, "client/");
  }

  for (const dir of RESUX_ASSET_PREFIX_DIRS) {
    if (pathname.startsWith(`/__resux/${dir}/`) || pathname.startsWith(`/__resux/runtime/${dir}/`)) {
      return pathname.replace(/^\/__resux\//, "client/");
    }
  }

  return null;
}

// Subdirectories served both from the built client output and from the vite dev server.
const RESUX_ASSET_PREFIX_DIRS = ["plugins", "middleware", "handlers", "vue-islands", "chunks", "assets"] as const;

function resolveResuxViteAssetUrl(pathname: string): string | null {
  if (pathname === "/__resux/runtime-client.mjs") {
    return "/runtime-client.mjs";
  }
  if (pathname === "/__resux/media.mjs") {
    return "/media.mjs";
  }
  if (pathname === "/__resux/client-enhancements.mjs") {
    return "/client-enhancements.mjs";
  }

  for (const dir of RESUX_ASSET_PREFIX_DIRS) {
    if (pathname.startsWith(`/__resux/${dir}/`)) {
      return pathname.replace(/^\/__resux\//, "/");
    }
  }

  return null;
}

function isViteInternalRequest(pathname: string): boolean {
  return (
    pathname === "/runtime-client.mjs" ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/node_modules/.vite/") ||
    pathname.startsWith("/assets/_fonts/") ||
    pathname.includes("/_fonts/")
  );
}

async function importManifest(outDir: string, dev = false): Promise<LoadedManifest> {
  const file =
    !dev && (await exists(path.join(outDir, "server-bundle", "index.mjs")))
      ? path.join(outDir, "server-bundle", "index.mjs")
      : path.join(outDir, "server", "manifest.mjs");
  const stats = await stat(file);
  return import(`${pathToFileURL(file).href}?t=${stats.mtimeMs}`) as Promise<LoadedManifest>;
}

function readQuery(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};

  for (const [key, value] of url.searchParams) {
    const existing = query[key];
    if (Array.isArray(existing)) {
      existing.push(value);
    } else if (existing !== undefined) {
      query[key] = [existing, value];
    } else {
      query[key] = value;
    }
  }

  return query;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}
