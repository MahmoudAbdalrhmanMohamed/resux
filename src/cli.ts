import { robotsBypassAgents } from "./geo/crawlers.js";
import { resolveInstalledPackage } from "./installed-package.js";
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
import { isInsideProjectRelative, projectRelativePath } from "./compiler/path-identity.js";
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
  createDevChangeQueue,
  createDevSourceWatcher,
  describeDevWatchError,
  describePollerFallback,
  devSourceIdentity,
  devWatchIgnored,
  devWatchTargets,
} from "./dev-watch.js";
import {
  describeCompileEnd,
  describeCompileStart,
  describeDevChange,
  describeDevLockfileChange,
  describeDevIdle,
  describeDevRepeat,
  logsDevDirty,
  logsDevIdle,
} from "./dev-compile-progress.js";

import {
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
import { enforceBuiltOutputGuard } from "./halal-core/build-output-guard.js";
import { enforceDevGuard, enforceBuildGuard } from "./halal-core/build-guards.js";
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
import {
  IMMUTABLE_CACHE_CONTROL,
  RESUX_PLACEHOLDER_SVG,
  compareStrings,
  createResuxNodeHandler,
  devHalalOverlayScript,
  devReloadClients,
  encodingQuality,
  DEV_LOCKFILE_NAMES,
  devSourceKey,
  devSourceSnapshot,
  ensureDevBuild,
  markDevBuildClean,
  whenDevBuildIdle,
  exists,
  fileContents,
  handleRequest,
  importRuntimeModule,
  latestSourceMtime,
  rootEntrySignature,
  parseAcceptEncoding,
  runCompilerBuild,
  shouldSkipDevWatch,
  version,
  ResuxNodeHandlerOptions,
  ResuxMediaTransformResult,
  ResuxImageRequestOptions,
  ResuxVideoRequestOptions,
  PrerenderAsyncDataPayload,
  LoadedManifest,
  setDevBuildDirty,
  setDevHalalOverlayScript,
} from "./server/runtime.js";
export { createResuxNodeHandler } from "./server/runtime.js";
export type { ResuxNodeHandlerOptions } from "./server/runtime.js";

let devReloadRevision = 0;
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




type DeployPreset = "node" | "docker" | "nitro";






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
  // A port someone named is a decision, not a suggestion: --port or PORT pins the socket, and a busy port is then an
  // error rather than a move to the next one. Only the default port is allowed to walk.
  const requestedPort = cliOptions.port ?? (process.env.PORT || undefined);
  const port = readPort(requestedPort, 3000);
  const portExplicit = requestedPort !== undefined;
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
        `Built ${result.routes.length} route(s) into ${toAppRelativePath(process.cwd(), outDir)}`,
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
        `Compiled ${result.routes.length} route(s) into ${toAppRelativePath(process.cwd(), outDir)}`,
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
        ? await scanAiDelivery(path.join(appRoot, ".output", "public"), appRoot)
        : null;
      if (cliOptions.json) {
        console.log(JSON.stringify(aiDelivery ? { ...report, aiDelivery } : report, null, 2));
      } else {
        console.log(`Resux check: ${report.ok ? "ok" : "issues found"}`);
        console.log(`Root: ${toAppRelativePath(process.cwd(), report.appRoot)}`);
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
      console.log(`Prepared Resux project at ${toAppRelativePath(process.cwd(), appRoot)}.`);
    } else if (command === "dev") {
      warnOnSymlinkedFramework(appRoot);
      await enforceDevGuard(appRoot, outDir);
      setDevHalalOverlayScript((await resolveDevHalalOverlay(appRoot, outDir)) ?? "");
      await runTailwindBuild(appRoot, tailwind, false);
      // A compile error in one file used to end the process here, before anything listened: the person saw
      // "connection refused" in the browser and the reason only in a terminal they were not watching. The server
      // comes up either way and serves the compiler's message until the file is fixed and the watcher rebuilds.
      const devBuildState: { error?: string } = {};
      let devBuildResult: Awaited<ReturnType<typeof runCompilerBuild>> | undefined;
      // The first compile runs before anything listens, so it is the one a person sees nothing from while it works.
      const devCompileStartedAt = Date.now();
      console.log(describeCompileStart());
      try {
        devBuildResult = await runCompilerBuild(appRoot, outDir, { ...buildOptions, vite: "dev" });
        console.log(describeCompileEnd({ durationMs: Date.now() - devCompileStartedAt }));
        // The startup compile is a drained point like any other: when it returns, nothing is left to build. It is the
        // one a test waits on before it can call the server idle, because the request that follows needs no build.
        if (logsDevIdle()) {
          console.log(describeDevIdle());
        }
      } catch (error) {
        console.error(describeCompileEnd({ durationMs: Date.now() - devCompileStartedAt, error }));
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
      try {
        await startServer({
          appRoot,
          outDir,
          port,
          portExplicit,
          host: cliOptions.host,
          open: cliOptions.open === true,
          https: cliOptions.https === true,
          dev: true,
          buildOptions,
          vite,
          securityHeaders,
          devBuildState,
        });
      } catch (error) {
        // The watchers start only once the socket is ours. A port that cannot be bound has to end the process with the
        // reason on screen, and a Vite dev server or a Tailwind watcher left holding the event loop would print the
        // error and then sit there, which reads as a hang rather than a failure.
        await vite.close();
        throw error;
      }
      startTailwindWatch(appRoot, tailwind);
      startDevWatcher(vite, appRoot, outDir, buildOptions, devBuildState);
    } else if (command === "preview" || command === "start") {
      warnOnSymlinkedFramework(appRoot);
      // Only an explicit loopback --host serves nothing beyond this machine: with no --host the server listens on
      // every interface, so the report really is reachable from elsewhere and the warning stays.
      enforcePreviewGuard(outDir, { localOnly: bindsToLoopbackOnly(cliOptions.host) });
      if (await previewNeedsBuild(outDir, buildOptions, appRoot)) {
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
        portExplicit,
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
  // The install is found through the shared resolver, so a tailwindcss whose "exports" does not expose ./package.json is
  // found through its entry the way every other reader of an install finds it. This asked for ./package.json with
  // nothing behind it, which is the assumption the rest of the framework stopped making.
  const installed = resolveInstalledPackage(appRoot, "tailwindcss");
  if (installed.status !== "found") {
    const reason = installed.status === "unreadable"
      ? `its package.json could not be read (${installed.manifestPath ?? installed.root ?? appRoot})`
      : "it does not resolve from this app";
    throw new ResuxCliError(
      `Detected assets/css/tailwind.css but could not resolve the tailwindcss CLI from this app. Install it in the app's dependencies. ${reason}`,
    );
  }
  const packageJsonPath = path.join(installed.root, "package.json");
  try {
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

    return path.resolve(installed.root, binValue);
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
    `Tailwind build ${minify ? "(minified) " : ""}${toAppRelativePath(appRoot, pipeline.inputFile)} -> ${toAppRelativePath(appRoot, pipeline.outputFile)}`,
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
    `Tailwind watch ${toAppRelativePath(appRoot, pipeline.inputFile)} -> ${toAppRelativePath(appRoot, pipeline.outputFile)}`,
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

export async function previewNeedsBuild(
  outDir: string,
  buildOptions: BuildOptions,
  root: string = process.cwd(),
): Promise<boolean> {
  if (!(await exists(path.join(outDir, "server", "manifest.mjs")))) {
    return true;
  }

  // A deploy artifact carries the server without the build directory: manifest.json is written beside it and is not
  // shipped. Rebuilding is the safe answer, but doing it in silence reads as a slow start and leaves the person
  // guessing, so say what was missing and what would avoid it.
  const manifestFile = path.join(outDir, "manifest.json");
  if (!(await exists(manifestFile))) {
    console.warn(
      `[resux] ${toAppRelativePath(root, outDir)} has no manifest.json, so the client assets cannot be checked and the project is being rebuilt. `
      + `Ship the build directory beside the server to serve the artifact exactly as it was built.`,
    );
    return true;
  }

  try {
    const manifest = JSON.parse(
      await readFile(manifestFile, "utf8"),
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
  } catch (error) {
    console.warn(
      `[resux] ${toAppRelativePath(root, manifestFile)} could not be read (${error instanceof Error ? error.message : String(error)}), `
      + `so the project is being rebuilt.`,
    );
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

/**
 * The app root as a sentence names it: "this directory" when the command was run there, otherwise the path relative to
 * where it was run. A resolved absolute path in a message is the machine's business, not the reader's, and it is the
 * one part of a sentence that changes between Windows and POSIX.
 */
function describeRoot(appRoot: string): string {
  const shown = toAppRelativePath(process.cwd(), appRoot);
  return shown === "." ? "this directory" : shown;
}

async function inspectProject(
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  json = false,
  target?: string,
): Promise<void> {
  if (await previewNeedsBuild(outDir, buildOptions, appRoot)) {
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
  // What the build recorded as a literal transform, and what it could not read: both are facts about this build, so an
  // empty list is only meaningful beside the count of places it could not look.
  const imageTransformsUnread = (buildManifest as { imageTransformsUnread?: { dynamicTags?: number; computedOptions?: number } } | null)
    ?.imageTransformsUnread;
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
      unread: {
        dynamicTags: Number(imageTransformsUnread?.dynamicTags ?? 0),
        computedOptions: Number(imageTransformsUnread?.computedOptions ?? 0),
      },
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

  console.log(`Resux app: ${toAppRelativePath(process.cwd(), summary.appRoot)}`);
  console.log(`Build dir: ${toAppRelativePath(appRoot, summary.outDir)}`);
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
      console.log(`  ${route.path} -> ${toAppRelativePath(appRoot, route.file)}`);
    }
  }

  if (summary.serverHandlers.length) {
    console.log("\nServer handlers");
    for (const handler of summary.serverHandlers) {
      console.log(
        `  ${handler.method ? `${handler.method} ` : ""}${handler.path} -> ${toAppRelativePath(appRoot, handler.file)}`,
      );
    }
  }

  if (Object.keys(routeRules).length) {
    console.log("\nRoute rules");
    for (const [routePath, rule] of Object.entries(routeRules)) {
      console.log(`  ${routePath} ${JSON.stringify(rule)}`);
    }
  }

  const imageTransforms = summary.images.transforms as Array<{
    tag?: string;
    file?: string;
    line?: number;
    props?: Record<string, string>;
  }>;
  if (imageTransforms.length || summary.images.unread.dynamicTags || summary.images.unread.computedOptions) {
    console.log("\nImage transforms");
    for (const transform of imageTransforms) {
      const props = Object.entries(transform.props ?? {})
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join(" ");
      console.log(`  <${transform.tag}> ${props} (${toAppRelativePath(appRoot, String(transform.file))}:${transform.line})`);
    }
    if (summary.images.unread.dynamicTags || summary.images.unread.computedOptions) {
      console.log(
        `  not recorded: ${summary.images.unread.dynamicTags} image tag(s) with a transform prop written as a binding, `
        + `${summary.images.unread.computedOptions} useResuxImage call site(s) whose options are computed at run time`,
      );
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
    // Asked through the shared resolver, the same answer the compiler and the deploy read. Resolving
    // "resuxjs/package.json" through createRequire answered "not installed" for an install whose "exports" lists
    // subpaths and nothing else, and that false refuses every writing command with "the package cannot be found from
    // there" - an install misjudged by the shape of its exports field, one layer up from where the rest of the
    // framework stopped making that assumption.
    resolvesResuxjs = resolveInstalledPackage(appRoot, "resuxjs").status === "found";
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
/**
 * Exported for the tests: the marker read it performs is the only place the self-reference answer is observable, and a
 * writing command that refused the framework's own checkout would be the defect this guard exists to prevent.
 */
export async function assertResuxProject(command: string, appRoot: string): Promise<void> {
  const project = await inspectResuxProject(appRoot);
  if (project.packageJsonError !== null) {
    throw new ResuxCliError(
      `package.json in ${describeRoot(appRoot)} could not be read: ${project.packageJsonError}`,
      { hint: "Fix the JSON and run the command again." },
    );
  }
  // A directory can carry a config and a pages tree and still not be an app root: without a package.json nothing here
  // is installed, and the dev server used to spend forever self-hosting fonts and never answer a request. Say it in one
  // sentence instead of looping.
  if (!project.packageJsonPresent) {
    throw new ResuxCliError(
      `resux ${command} runs inside a Resux project, and ${describeRoot(appRoot)} has no package.json.\n`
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
    `resux ${command} runs inside a Resux project, and ${describeRoot(appRoot)} is not one:\n`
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
    `package.json in ${describeRoot(appRoot)} lists resuxjs, but the package cannot be found from there, so the Nitro config this `
    + "build writes cannot import it.",
    { hint: `Run "npm install" in ${describeRoot(appRoot)} and run the command again.` },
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
            // The same inputs the framework writes the file with, so the comparison is like for like. It was not: the
            // trace includes are resolved from the built server bundle, and this call left them empty, so on any app
            // that had ever built the file it would write carried `traceInclude: []` while the app's own file carried
            // the framework's entries - and writeDeploymentFile refuses on any difference, so every app that had built
            // was told "nitro.config.ts already exists. Re-run with --force to overwrite it." The performance headers
            // had the same shape of gap: a config that set them was compared against the defaults.
            contents: createNitroConfig(
              await resolveConfiguredCompatibilityDate(appRoot),
              await resolveConfiguredPerformanceHeaders(appRoot),
              await resolveConfiguredPrerenderRoutes(appRoot),
              await resolveResuxTraceIncludes(appRoot),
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
 *
 * The install is resolved through `resolveInstalledPackage`, the same answer the compiler's subpath check, the deploy's
 * optimizer copy and the halal scan read. That finds an install whose "exports" hides ./package.json, which this
 * resolve alone did not: the warning then fires for a symlinked checkout of that shape too, and `tests/framework-
 * install-shape.test.ts` builds that checkout and asserts it is a symlink before it asserts the warning.
 *
 * An install whose manifest will not parse keeps today's silence. There is no shape to report - the realpath of a
 * package whose manifest is broken proves nothing about how the build will treat it - so it is left out rather than
 * guessed at. The same goes for an install whose root could not be canonicalised: a path this check cannot compare is
 * not a path it may describe, and saying nothing is the honest answer.
 */
export function resolveFrameworkInstallShape(appRoot: string): FrameworkInstallShape | null {
  const installed = resolveInstalledPackage(appRoot, "resuxjs");
  // Not resolvable from the app root at all: the app does not depend on resuxjs, or a linker this resolver cannot
  // follow from here. There is no path to report, so say nothing. A framework checkout building its own app resolves
  // through package self-reference to the checkout root, which is outside node_modules, and warns.
  if (installed.status !== "found") return null;
  // A root the resolver could not canonicalise is a root this check cannot compare: on Windows it can still be the 8.3
  // short form, which does not match the node_modules test below and would report a normal install as a symlinked
  // checkout. A warning that fires on a normal install is worse than one that misses, so there is no shape to report.
  if (!installed.rootCanonical) return null;
  const packageRoot = installed.root;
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
        [],
        await resolveResuxTraceIncludes(appRoot),
      ),
      false,
    );
  } else {
    await upgradeNitroConfigForResux(nitroConfigFile, await resolveResuxTraceIncludes(appRoot));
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
/**
 * One module handler with its path spelled relative to the app root when it lives inside it, and left alone when it does
 * not.
 *
 * Both sides are resolved before the comparison: a module that registers a handler under a root spelled differently from
 * the app root - a symlink, a junction, a short name - would otherwise read as outside the app and stay absolute, which
 * makes the config depend on the machine that wrote it. The containment test is separator-aware, so a handler under a
 * directory called `..foo` is inside the app rather than outside it.
 *
 * @internal
 */
export function moduleHandlerEntry(appRoot: string, entry: NitroHandlerContribution): NitroHandlerContribution {
  const relative = projectRelativePath(appRoot, entry.handler);
  return {
    ...entry,
    handler: isInsideProjectRelative(relative) ? `./${relative}` : entry.handler,
  };
}

async function collectModuleHandlers(appRoot: string, buildOptions: BuildOptions): Promise<NitroHandlerContribution[]> {
  const handlers: NitroHandlerContribution[] = [];
  await buildOptions.hooks?.callHook("nitro:handlers", { handlers });
  if (handlers.length === 0) {
    return [];
  }
  const entries = handlers.map((entry) => moduleHandlerEntry(appRoot, entry));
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
    throw new ResuxCliError(`${toAppRelativePath(process.cwd(), packageJsonPath)} exports no ESM entry for ".", so this build cannot load Nitro from it.`);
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
      `[resux] The Nitro at ${toAppRelativePath(process.cwd(), resolved.packageJson)} carries no readable version, so this build cannot check it against `
      + `the framework's Nitro ${frameworkVersion}.`,
    );
    return;
  }
  if (major(resolved.version) === major(frameworkVersion)) {
    return;
  }
  throw new ResuxCliError(
    `This build resolved Nitro ${resolved.version} from ${toAppRelativePath(process.cwd(), resolved.packageJson)}, but the framework runs Nitro `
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


/**
 * The framework modules the app's own server code imports, as paths Nitro's trace can follow.
 *
 * The bundle that carries those imports is loaded at request time by a computed path, so the trace never sees them and
 * never copies the graph they reach: an app whose route imports `resuxjs/halal` shipped without the compiler its scanner
 * needs, and on the node target every route answered 500 at startup. The paths are relative to the app root because the
 * artifact has to stay relocatable.
 */
async function resolveResuxTraceIncludes(appRoot: string): Promise<string[]> {
  const bundleRoot = path.join(appRoot, ".resux", "server-bundle");
  if (!(await exists(bundleRoot))) {
    return [];
  }
  const found = new Set<string>();
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (!/\.(mjs|js)$/.test(entry.name)) {
        continue;
      }
      const text = await readFile(full, "utf8");
      for (const match of text.matchAll(/(?:from|import\()\s*["'](resuxjs\/[A-Za-z0-9._/-]+)["']/g)) {
        found.add(match[1]);
      }
    }
  };
  await walk(bundleRoot);
  // The framework's own runtime and the vue entries are imported by every app that renders anything, and their graphs
  // are the framework's own packages. Naming them copies vue and its build-time compiler into every app's artifact
  // without making an island render in the isolated artifact - the prune removes what the walk cannot see, and
  // @vue/compiler-ssr reaches @vue/compiler-dom through a bare require it does not follow. The halal subpath is the case
  // this exists for: its graph imports typescript, which the artifact does not carry, and the route fails without it.
  // The framework's own request path (`resuxjs/runtime`) is on the trace already, through the entry the build imports.
  // The island renderer is not: `resuxjs/vue-runtime` and `resuxjs/vue-server-renderer` are loaded from the server
  // bundle at request time, so an island in the isolated artifact served the placeholder with "Cannot find package
  // 'vue'". Naming them puts vue and the @vue packages in the artifact, which the prune now keeps the rest of.
  const ownRuntimeSubpaths = new Set(["runtime", "runtime/index"]);
  const includes: string[] = [];
  for (const specifier of [...found].sort((a, b) => a.localeCompare(b))) {
    const subpath = specifier.slice("resuxjs/".length);
    if (ownRuntimeSubpaths.has(subpath)) {
      continue;
    }
    for (const candidate of [`${subpath}.js`, `${subpath}/index.js`]) {
      const relative = path.posix.join("node_modules", "resuxjs", "dist", candidate);
      if (await exists(path.join(appRoot, relative))) {
        includes.push(relative);
        break;
      }
    }
  }
  return includes;
}

/**
 * Converges a project's nitro.config.ts on the app-root alias the generator writes.
 *
 * An app scaffolded before this block existed carries `"@": process.cwd()` (or no alias at all), and leaving it there
 * keeps two problems alive: the short-name spelling on Windows, and a file that disagrees with what the generator would
 * write, which is what makes the Nitro deploy preset refuse with "nitro.config.ts already exists". So the pair is
 * rewritten in place - the same text, the same imports - rather than left alone.
 *
 * A project that wrote its own alias values is not touched: those are its statement about its own imports, and this is
 * the framework's own shape being brought forward, not a rewrite of someone's config.
 */
/**
 * The offset just past the last top-level `import` statement.
 *
 * A line-anchored pattern is not enough: a prettier-formatted named import spans several lines, and inserting after its
 * first line puts the new imports inside the braces. The scan walks each statement to its `;`, or - in a file that
 * writes no semicolons - to the line break that follows its from-clause.
 */
function endOfLastImport(source: string): number {
  const starts = /^import\b/gm;
  let end = 0;
  let match: RegExpExecArray | null;
  while ((match = starts.exec(source)) !== null) {
    let depth = 0;
    let quote: string | null = null;
    let i = match.index;
    for (; i < source.length; i += 1) {
      const character = source[i]!;
      if (quote) {
        if (character === quote) quote = null;
        continue;
      }
      if (character === '"' || character === "'" || character === "`") {
        quote = character;
        continue;
      }
      if (character === "{") depth += 1;
      else if (character === "}") depth -= 1;
      else if (depth === 0 && character === ";") {
        i += 1;
        break;
      } else if (depth === 0 && character === "\n" && /\bfrom\s*["'][^"']*["']\s*$/.test(source.slice(match.index, i))) {
        break;
      }
    }
    // The newline that ends the statement belongs to it, so the insertion goes on a line of its own.
    end = source[i] === "\n" ? i + 1 : i;
    starts.lastIndex = end;
  }
  return end;
}

export function withCanonicalAppRootAlias(source: string): string {
  if (source.includes("appRootAlias")) {
    return source;
  }
  const frameworkPair = /(["'])@\1\s*:\s*process\.cwd\(\)/.test(source) || /(["'])~\1\s*:\s*process\.cwd\(\)/.test(source);
  const hasAliasBlock = /^\s*alias\s*:/m.test(source);
  if (hasAliasBlock && !frameworkPair) {
    return source;
  }
  let body = source;
  const missingImports: string[] = [];
  const nodeFsNamed = /^import\s*\{([^}]*)\}\s*from\s*(["'])node:fs\2(\s*;?)(\s*)$/m.exec(body);
  const nodeFsAny = /^import\s[^;\n]*?from\s*(["'])node:fs\1\s*;?\s*$/m.test(body);
  // By binding, not by text: `import { realpathSync as rp }` mentions the name and binds `rp`, so a text test would
  // decide realpathSync was already available and the block would fail at run time - inside two try/catch levels that
  // swallow it - leaving the root un-canonicalised with nothing reporting it.
  const nodeFsLocals = new Set(
    (nodeFsNamed?.[1] ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
      .map((entry) => {
        const parts = entry.split(/\s+as\s+/);
        return (parts[1] ?? parts[0]!).trim();
      }),
  );
  const bindsRealpathSync = nodeFsLocals.has("realpathSync");
  if (nodeFsNamed && !bindsRealpathSync) {
    // Folded into the named list, tolerating what formatters emit: a trailing comma before the brace, and no semicolon.
    const names = nodeFsNamed[1]!.replace(/^\s+/, "").replace(/[\s,]+$/, "");
    body = body.replace(
      nodeFsNamed[0],
      `import { ${names}, realpathSync } from ${nodeFsNamed[2]}node:fs${nodeFsNamed[2]}${nodeFsNamed[3]}`,
    );
  } else if (!nodeFsAny || !bindsRealpathSync) {
    // A namespace, default or aliased import of node:fs has no binding called realpathSync to use, so the helper's own
    // import is added beside it - legal, because the local names differ. A typeof guard would not save a missing
    // binding: it guards a bare name, not a property read on an object that was never declared.
    missingImports.push('import { realpathSync } from "node:fs";');
  }
  if (!/from\s+["']node:path["']/.test(body)) {
    missingImports.push('import path from "node:path";');
  }
  if (!/from\s+["']node:url["']/.test(body)) {
    missingImports.push('import { fileURLToPath } from "node:url";');
  }
  if (hasAliasBlock) {
    body = body
      .replace(/(["'])@\1\s*:\s*process\.cwd\(\)/g, (_match, quote: string) => `${quote}@${quote}: appRootAlias`)
      .replace(/(["'])~\1\s*:\s*process\.cwd\(\)/g, (_match, quote: string) => `${quote}~${quote}: appRootAlias`);
  } else {
    body = body.replace(
      /(export\s+default\s+(?:defineNitroConfig\s*\(\s*)?\{)/,
      (match) => `${match}\n  alias: {\n    "@": appRootAlias,\n    "~": appRootAlias\n  },`,
    );
  }
  // The imports and the block go where the generator puts them - after the last import and before the first function -
  // so an upgraded config is the file the generator would write, not a file that differs in ordering. That equality is
  // what stops the Nitro deploy preset refusing a config it would itself have produced.
  const insertAt = endOfLastImport(body);
  const head = body.slice(0, insertAt);
  const tail = body.slice(insertAt).replace(/^\s*\n/, "");
  const added = missingImports.length > 0 ? `${missingImports.join("\n")}\n` : "";
  return `${head}${added}\n${APP_ROOT_ALIAS_SOURCE}\n\n${tail}`;
}

/** The configs whose rewrite has already been announced, so prepare and build do not each print it. */
const announcedNitroConfigUpdates = new Set<string>();

async function upgradeNitroConfigForResux(configFile: string, traceIncludes: string[] = []): Promise<void> {
  let source: string;
  try {
    source = await readFile(configFile, "utf8");
  } catch {
    return;
  }

  let updated = upgradeNitroConfigSpecifier(source);
  updated = withResuxRouteOwnership(updated);
  // A project that already has a config takes this path - createNitroConfig only writes a config the project does not
  // have - so the trace has to be told here too. JSON, interpolated once: the block cannot be mis-escaped, and the generated file can
  // be read and asserted before a build runs.
  if (traceIncludes.length > 0) {
    // The scaffold ships the block with an empty list, so an app that has not built yet carries the key: fill it rather
    // than treating its presence as "already handled", which would leave every app with an empty trace.
    if (/traceInclude:\s*\[\s*\]/.test(updated)) {
      updated = updated.replace(/traceInclude:\s*\[\s*\]/, `traceInclude: ${JSON.stringify(traceIncludes)}`);
    } else if (!updated.includes("traceInclude")) {
      updated = updated.replace(
        /export default defineNitroConfig\(\{/,
        `export default defineNitroConfig({\n  externals: {\n    traceInclude: ${JSON.stringify(traceIncludes)}\n  },`,
      );
    }
  }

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

  updated = withCanonicalAppRootAlias(updated);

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
  // Once per file per process: prepare and build both call this, and two identical lines read as two rewrites.
  const announced = path.resolve(configFile);
  if (!announcedNitroConfigUpdates.has(announced)) {
    announcedNitroConfigUpdates.add(announced);
    console.log("Updated nitro.config.ts with Resux compatibility defaults.");
  }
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
    throw new ResuxCliError(`${toAppRelativePath(process.cwd(), directory)} is not a directory.`);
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
      let source: string;
      try {
        source = await readFile(file, "utf8");
      } catch {
        // The catch covers a file that cannot be read - a broken link, a directory in the way, a permission the process
        // does not have - and nothing else: fall back to the next file, then to the generated default.
        continue;
      }
      const match = /compatibilityDate\s*:\s*["'`]([^"'`]+)["'`]/.exec(source);
      if (match?.[1]) {
        // A value the project wrote is checked here exactly as the resolver checks it, and a refusal propagates: the
        // date that gets generated is either the project's own or the default it never had to fall back from, and a
        // refused value stops the command before `nitro.config.ts` is written. Swallowing it here wrote the framework
        // default into the file first, so a refusal left behind a config with a date the project never asked for.
        return resolveResuxConfig({ compatibilityDate: match[1] }).compatibilityDate;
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
/**
 * The app-root alias block the generated config carries, and the one an upgrade writes into an existing config.
 *
 * One text for both, because two copies drift: the scaffold test compares the template to `createNitroConfig()`, and an
 * upgrade that wrote a different block would leave an existing app's file disagreeing with the generator - which is what
 * made the Nitro deploy preset refuse a config it would have written itself.
 */
export const APP_ROOT_ALIAS_SOURCE = `// The app root is this file's own directory, resolved when the config runs rather than written into it: a config that
// carried a path from the machine that generated it would only be right there, and a fresh clone would disagree with
// its own scaffold. Windows reaches one directory under an 8.3 short name and a long one, and an alias built from the
// short spelling resolves the app's imports to a path the compiler's own root comparison does not recognise, so the root
// is canonicalised here - the platform's realpath first, because it is the only one that expands a short name.
const appRootAlias = (() => {
  const root = path.dirname(fileURLToPath(import.meta.url));
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(root) : realpathSync(root);
  } catch {
    try {
      return realpathSync(root);
    } catch {
      return root;
    }
  }
})();`;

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
  traceIncludes: string[] = [],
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
import { existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

${APP_ROOT_ALIAS_SOURCE}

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
  // The framework modules this app's own bundle imports, named for Nitro's trace so it copies the graph they reach.
  externals: {
    traceInclude: ${JSON.stringify(traceIncludes)}
  },
  // Same "@/" and "~/" app-root aliases the Vite client build and resux start use,
  // so server handlers can import them in the built Nitro output too.
  alias: {
    "@": appRootAlias,
    "~": appRootAlias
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
  // The root as the platform names it, because this value is used verbatim: a root reached in a spelling Vite does not
  // use produces two URLs for one file. See canonicalDevPath.
  const root = canonicalDevPath(appRoot);
  return {
    "/__resux/runtime-client.mjs": path.join(
      canonicalDevPath(outDir),
      "vite-client",
      "runtime-client.mjs",
    ),
    vue: vueRuntimeEntry(),
    "@": normalizePath(root),
    "~": normalizePath(root),
  };
}

/**
 * A path as the platform names it, for the dev server's own path arithmetic.
 *
 * Windows reaches one directory under two names: an 8.3 short name (`C:\Users\RUNNER~1\AppData\Local\Temp`, which
 * is what `os.tmpdir()` answers with) and the long one (`C:\Users\runneradmin\AppData\Local\Temp`). The JavaScript
 * realpath resolves links and junctions but leaves a short name alone; only the platform's own does. That difference
 * mattered here: the alias value below is used verbatim, while every import Vite resolves itself is canonicalised with
 * the native realpath, so a project root reached in its short spelling produced one module URL through "~" and another
 * through a relative import - two URLs for one file, and a document's module map answers each URL with its own
 * evaluation. Measured on windows-latest: `/@fs/C:/Users/RUNNER~1/.../shared/singleton.ts` and
 * `/@fs/C:/Users/runneradmin/.../shared/singleton.ts`, two evaluations of a module with module-level state.
 */
export function canonicalDevPath(value: string): string {
  try {
    return typeof realpathSync.native === "function" ? realpathSync.native(value) : realpathSync(value);
  } catch {
    try {
      return realpathSync(value);
    } catch {
      // A path that does not exist yet keeps the spelling it was given; the aliases name files that do.
      return value;
    }
  }
}

/**
 * The three paths the dev server is built from, all derived from one canonicalised output directory.
 *
 * `startViteDevServer` takes its Vite root and its aliases from here rather than from the directory it was handed: a
 * short-name spelling in one of them and the canonical spelling in the other is the disagreement that put one file
 * behind two URLs on Windows, so there is one place to be right and one place to test.
 */
export function devServerPaths(outDir: string): { outDir: string; appRoot: string; viteRoot: string } {
  const canonical = canonicalDevPath(outDir);
  return {
    outDir: canonical,
    appRoot: path.dirname(canonical),
    viteRoot: path.join(canonical, "vite-client"),
  };
}

export async function startViteDevServer(
  outDir: string,
  buildOptions: BuildOptions,
  cliOptions: CliOptions,
  contributions?: ResuxModuleContributions,
): Promise<ViteDevServer> {
  // Both the Vite root and the aliases come from this, so it is canonicalised once, before either is derived from it:
  // a short-name spelling here is what put one file behind two URLs on Windows (see canonicalDevPath).
  const devPaths = devServerPaths(outDir);
  outDir = devPaths.outDir;
  const appRoot = devPaths.appRoot;
  const [{ createServer: createViteServer }, { default: vuePlugin }] =
    await Promise.all([
      importRuntimeModule<typeof import("vite")>("vite"),
      importRuntimeModule<typeof import("@vitejs/plugin-vue")>("@vitejs/plugin-vue"),
    ]);
  const hmrPort = 30000 + Math.floor(Math.random() * 20000);
  const viteConfig: Record<string, unknown> = {
    root: devPaths.viteRoot,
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
  // The tree as the watchers find it, and as built: the startup compile and the generated files that follow it are done
  // before this runs, so nothing here is a change the server still owes a build for.
  markDevBuildClean(appRoot, outDir);
  let lastSourceMtime = latestSourceMtime(appRoot, outDir);
  let lastRootEntries = rootEntrySignature(appRoot, outDir);
  // The paths that exist right now. The watcher's first look at one of these is its initial scan, not a save, and that
  // is decided by the path being in this set rather than by a clock: a slow runner that takes a second to walk the tree
  // has its adds judged the same way as a fast one, because the criterion is the file's existence at start, not the
  // time it arrived. Each path is compared once and then dropped, so the set empties as the scan finishes and nothing
  // is gated afterwards. A file created later is not in it, and neither is a path the first event already consumed.
  const watchTargets = devWatchTargets(appRoot);
  // One copy of the initial set per watcher. Two watchers report the same existing file at startup - Vite's chokidar
  // watcher and the node watcher here - and a set shared between them is consumed by whichever speaks first, so the
  // other one's report of a file that was already there looks exactly like a save and costs a compile nobody asked for.
  // Each watcher consumes its own copy: the first event it delivers for a pre-existing path is judged by mtime, and
  // everything it delivers after that rebuilds.
  const initialSnapshot = devSourceSnapshot(watchTargets, appRoot, outDir);
  const initialPaths = {
    vite: new Set(initialSnapshot),
    source: new Set(initialSnapshot),
  };
  // The content each path held in the last build that compiled it, so an event that arrives late can be told from a
  // save. A save reaches the server more than once - two watchers, and a save that keeps its mtime is a write followed
  // by a time restore - and the queue's window only merges the ones that arrive close together. This is what covers the
  // ones that do not: on macOS those two events landed on either side of the window and the app compiled the same
  // content twice (#1178). Bounded, because a long dev session on a big tree must not grow a record per file it has
  // ever rebuilt; the oldest entry is dropped first, and a path with no entry simply rebuilds.
  const consumedIdentities = new Map<string, string>();
  const CONSUMED_IDENTITY_LIMIT = 512;
  // The paths that have asked for a build since the last one started, with the content each held when it asked. A build
  // consumes the whole tree, so the claim it leaves behind has to cover every path that asked for it, not only the last
  // one the queue happened to name: the poller can report the app root inside the same flush as the file that changed,
  // and the file's own event was then never recorded, so its late duplicate cost a second compile of the same content.
  const queuedIdentities = new Map<string, string | undefined>();
  const rememberConsumedIdentity = (key: string, identity: string) => {
    // Re-inserted so the map's order is the order of last use, which is what makes the eviction below the oldest.
    consumedIdentities.delete(key);
    consumedIdentities.set(key, identity);
    while (consumedIdentities.size > CONSUMED_IDENTITY_LIMIT) {
      const oldest = consumedIdentities.keys().next();
      if (oldest.done) {
        break;
      }
      consumedIdentities.delete(oldest.value);
    }
  };
  const handleChange = (changedPath: string) => {
    // A watcher event and the poller see the same save: the watcher first, the poller up to half a second later. Taking
    // the mtime here, before the rebuild, is what stops the poller counting the same edit a second time.
    lastSourceMtime = Math.max(lastSourceMtime, latestSourceMtime(appRoot, outDir));
    lastRootEntries = rootEntrySignature(appRoot, outDir);

    const identityKey = devSourceKey(appRoot, changedPath);
    let batch = new Map<string, string | undefined>();
    buildOptions.changedPath = changedPath;
    // A build already in flight may be compiling exactly this content, and what that build consumed is only known once
    // it has finished, so the decision waits for it. Everything after this point is the same as it was: a save sets the
    // dirty flag and builds, a duplicate event for content the last build compiled does neither.
    void whenDevBuildIdle()
      .then(() => {
        const identityAtBuildStart = devSourceIdentity(changedPath);
        if (identityAtBuildStart !== undefined && consumedIdentities.get(identityKey) === identityAtBuildStart) {
          if (logsDevDirty()) {
            console.log(describeDevRepeat("queue", changedPath));
          }
          return false;
        }
        // The paths this build is for, taken as it starts: an event that arrives while it runs belongs to the next
        // build, not this one, and clearing here is what keeps the two apart.
        batch = new Map(queuedIdentities);
        queuedIdentities.clear();
        setDevBuildDirty(true);
        return ensureDevBuild(appRoot, outDir, buildOptions, vite);
      })
      .then((rebuilt) => {
        if (!rebuilt) {
          return;
        }
        // A claim per path that asked for this build, recorded only when the content is still the same when the build
        // finishes, so what is remembered is certainly what the build read. A path whose content moved during the build
        // keeps no claim at all, and its next event rebuilds.
        for (const [absolutePath, identityWhenQueued] of batch) {
          const key = devSourceKey(appRoot, absolutePath);
          const identityNow = devSourceIdentity(absolutePath);
          if (identityWhenQueued !== undefined && identityNow === identityWhenQueued) {
            rememberConsumedIdentity(key, identityWhenQueued);
          } else {
            consumedIdentities.delete(key);
          }
        }
        // The build's own writes are not edits: the watchers report them as they land, and a baseline left where it was
        // before the build would read them as a second save. Moved to the tree the build left behind, so only a write
        // that comes after it counts.
        lastSourceMtime = Math.max(lastSourceMtime, latestSourceMtime(appRoot, outDir));
        lastRootEntries = rootEntrySignature(appRoot, outDir);
        devBuildState.error = undefined;
        void buildOptions.hooks?.callHook("dev:reload", { appRoot, changedPath });
        notifyDevReloadClients("reload");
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

  // One save reaches this several times - two watchers, an atomic save's write and rename, and the poller - so the
  // events are coalesced before they cost a compile each.
  const changeQueue = createDevChangeQueue(handleChange, { delayMs: 80 });
  let lastLockfileNoticeAt = 0;
  const announceLockfileChange = (fileName: string) => {
    const now = Date.now();
    if (now - lastLockfileNoticeAt <= 1000) {
      return;
    }
    lastLockfileNoticeAt = now;
    console.log(describeDevLockfileChange(fileName));
  };
  // The lockfiles are read on the poll as well as watched: a scaffold can create one after the watchers start, and a
  // file that did not exist then is not watched by name. The poll is what makes the notice reliable rather than lucky.
  const lockfileStamps = (): Map<string, number> => {
    const stamps = new Map<string, number>();
    for (const name of DEV_LOCKFILE_NAMES) {
      try {
        stamps.set(name, statSync(path.join(appRoot, name)).mtimeMs);
      } catch {
        // Not there; a lockfile that appears shows up as a new entry.
      }
    }
    return stamps;
  };
  let lastLockfileStamps = lockfileStamps();
  const scheduleChange = (changedPath: string, fromPoller = false, watcher: "vite" | "source" = "source") => {
    // Before the skip check: these are skipped by the walk so they never cost a build, and that is exactly why the
    // notice has to be printed here instead of falling through to it.
    if (DEV_LOCKFILE_NAMES.has(path.basename(changedPath))) {
      announceLockfileChange(path.basename(changedPath));
      return;
    }
    if (shouldSkipDevWatch(changedPath, appRoot, outDir)) {
      return;
    }
    // A watcher reports the app root itself when an entry is created or removed inside it, and the build writes and
    // deletes a temp config at the app root on every compile. That event is the build's own work arriving through the
    // watcher, and a predicate written against file paths cannot tell it apart from a save: the root is inside the
    // boundary and its basename is not the temp config's, so shouldSkipDevWatch passes it - which is why the loop
    // survived the walk no longer counting the root's mtime. The names of the root's own entries can tell the
    // difference, because the temp config is filtered out of them: unchanged names mean the event was the build's temp
    // config and it is dropped, and a name that appeared or disappeared means a real change at the root - a file
    // deleted or a top-level directory renamed away - which is queued as before.
    if (!fromPoller && path.resolve(changedPath) !== path.resolve(appRoot) && initialPaths[watcher].delete(devSourceKey(appRoot, changedPath))) {
      // The first event for a path that was already in the tree is the watcher's initial scan, and it is judged by
      // mtime: a file that has not changed since the last build is not an edit. Every other event rebuilds whatever its
      // file's mtime says - a save that keeps an old mtime (`cp -p`, `rsync -t`, a restored backup) is a real save, and
      // a watcher that compared mtimes for the whole session would drop it in silence. A path that is gone cannot be
      // stat'd and is never skipped here: a deletion is a change the entry set alone would miss.
      let stats: ReturnType<typeof statSync> | undefined;
      try {
        stats = statSync(changedPath);
      } catch {
        stats = undefined;
      }
      if (stats && stats.mtimeMs <= lastSourceMtime) {
        return;
      }
    }
    if (!fromPoller && path.resolve(changedPath) === path.resolve(appRoot)) {
      const entries = rootEntrySignature(appRoot, outDir);
      if (entries === lastRootEntries) {
        return;
      }
      lastRootEntries = entries;
    }
    // A duplicate event for content the last build already compiled is not a save, however late it arrives. The queue
    // below merges the events of one save that arrive close together; this is what makes the merge independent of a
    // window, which is only ever a guess about how quickly a machine delivers two events. Only paths whose content can
    // be named are compared: a directory, a file too big to read, or one that cannot be read always rebuilds.
    if (!fromPoller) {
      const identity = devSourceIdentity(changedPath);
      if (identity !== undefined && consumedIdentities.get(devSourceKey(appRoot, changedPath)) === identity) {
        if (logsDevDirty()) {
          console.log(describeDevRepeat(watcher, changedPath));
        }
        return;
      }
      queuedIdentities.set(path.resolve(changedPath), identity);
    }
    if (logsDevDirty()) {
      console.log(describeDevChange(fromPoller ? "poller" : watcher, changedPath));
    }
    changeQueue.push(changedPath);
  };

  // Vite watches the project root itself, and the ignore predicate above keeps the dependency tree out of it. Adding
  // the root again with a "**/*" glob only re-walked it: chokidar 5 reads a glob as a literal path.
  vite.watcher.add(watchTargets);
  vite.watcher.on("all", (_event, changedPath) => {
    scheduleChange(changedPath, false, "vite");
  });

  // One recursive watcher per source target rather than one over the whole root, and an error from any of them is
  // reported instead of becoming an unhandled 'error' event that ends the dev server.
  const sourceWatcher = createDevSourceWatcher(appRoot, {
    onChange: (changedPath) => scheduleChange(changedPath, false, "source"),
    onError: (error, target) => {
      console.warn(describeDevWatchError(error, target));
    },
  });
  // Vite's own watcher fails the same way and its error was going nowhere, so a machine at its inotify limit saw a dev
  // server rebuilding on the poll with nothing on screen to say why.
  vite.watcher.on("error", (error: NodeJS.ErrnoException) => {
    console.warn(describeDevWatchError(error, appRoot));
  });
  if (sourceWatcher.targets.length === 0) {
    console.warn(describePollerFallback());
  }

  const poller = setInterval(() => {
    const nextLockfileStamps = lockfileStamps();
    for (const [name, mtime] of nextLockfileStamps) {
      if (lastLockfileStamps.get(name) !== mtime) {
        announceLockfileChange(name);
      }
    }
    lastLockfileStamps = nextLockfileStamps;
    const nextSourceMtime = latestSourceMtime(appRoot, outDir);
    // A deletion at the root cannot raise a maximum, so the entry set is what notices it: without this, deleting
    // app.vue or renaming pages/ away silently stopped the rebuild in the mode this poller exists for.
    const nextRootEntries = rootEntrySignature(appRoot, outDir);
    if (nextSourceMtime > lastSourceMtime || nextRootEntries !== lastRootEntries) {
      lastSourceMtime = nextSourceMtime;
      lastRootEntries = nextRootEntries;
      // The poller has already made the comparison this predicate would make - it compares the root's entry set
      // against the last one and only calls here when a name appeared or disappeared - so it says so, and the event is
      // queued as it always was. Applying the watcher's check here would compare the set against itself, because the
      // poller has just stored it, and that is what silenced a deletion at the root.
      scheduleChange(appRoot, true);
    }
  }, 500);
}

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
  /**
   * True when the port came from `--port` or `PORT` rather than the default. A named port binds exactly or fails: the
   * caller pinned it, and quietly moving to the next free one breaks whatever the pin was for - a container's port
   * mapping, a script, a test, a browser tab already open on that address.
   */
  portExplicit?: boolean;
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

  let boundPort: number;
  if (options.portExplicit === true) {
    try {
      await listen(server, options.port, options.host);
      boundPort = options.port;
    } catch (error) {
      if (!isAddressInUse(error)) {
        throw error;
      }
      throw new ResuxCliError(
        `Port ${options.port} is already in use. Stop what is listening there, or pass a different --port.`,
      );
    }
  } else {
    // The default port is a starting point, not a promise: walking forward from it is what lets `resux dev` start on a
    // machine that already has something on 3000.
    boundPort = await listenOnAvailablePort(server, options.port, options.host);
    if (boundPort !== options.port) {
      console.log(`Port ${options.port} is busy, using ${boundPort} instead.`);
    }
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

/** The highest port a socket can take. */
const MAX_PORT = 65535;

async function listenOnAvailablePort(
  server: ReturnType<typeof createHttpServer>,
  requestedPort: number,
  host?: string,
): Promise<number> {
  const maxAttempts = 20;
  if (requestedPort < 1 || requestedPort > MAX_PORT) {
    throw new ResuxCliError(`Port ${requestedPort} is outside the range 1-${MAX_PORT}.`);
  }
  // The walk stops at the top of the range instead of adding one to it. With 65535 taken it used to ask for 65536,
  // net threw ERR_SOCKET_BAD_PORT, and that was rethrown - so the message below, which is the whole point of the walk
  // failing, could never be reached. Every attempt that found its port unavailable now falls through to it.
  const lastPort = Math.min(requestedPort + maxAttempts - 1, MAX_PORT);

  for (let portToTry = requestedPort; portToTry <= lastPort; portToTry++) {
    try {
      await listen(server, portToTry, host);
      return portToTry;
    } catch (error) {
      if (!isPortUnavailable(error)) {
        throw error;
      }
    }
  }

  throw new ResuxCliError(
    `No available port found from ${requestedPort} to ${lastPort}.`,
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
 * Whether the default-port walk should try the next port rather than report the failure.
 *
 * EADDRINUSE is the ordinary case: something is listening. EACCES is the one that stopped `resux dev` from starting at
 * all on some Windows machines - a port inside a range reserved by Hyper-V, WSL or another component refuses the bind
 * instead of reporting it in use, and the walk threw where it should have moved on. A privileged port off Unix root
 * answers the same way, so the same crash was one `--port 80` away here.
 *
 * The explicit-port branch above is deliberately left alone: a port someone named still fails, and still names it.
 */
function isPortUnavailable(error: unknown): boolean {
  if (isAddressInUse(error)) {
    return true;
  }
  return error instanceof Error && "code" in error && error.code === "EACCES";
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
  preview   Serve the built app, rebuilding only when the build is incomplete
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
  --json              Print JSON output for inspect or check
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








/** Whether an Accept-Encoding header accepts an encoding at a quality above zero. */
export function acceptsEncoding(header: string | string[] | undefined, encoding: string): boolean {
  return encodingQuality(parseAcceptEncoding(header), encoding) > 0;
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
