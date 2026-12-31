// The production request pipeline. Nothing in this module may import the CLI: this is what `resuxjs/node` loads in a
// deployed function, and the CLI brings the build toolchain with it.
import type { BuildOptions } from "../compiler/index.js";
import { isOneEditApart } from "../core/config.js";
import { findApplicationRootFromModule, ownModuleDir, resolveBuildDirFromShippedConfig } from "../halal-core/config.js";
import { enforceProductionServerGuard } from "../halal-core/enforce.js";
import { formatHalalRefusal } from "../halal-core/runtime/refusal.js";
import { getHalalResponseScanner } from "../halal-core/runtime/responseScan.js";
import type { HalalResponseBodyKind, HalalResponseScanVerdict } from "../halal-core/runtime/responseScan.js";
import { contentTypeFromImageBytes } from "../media/imageContentType.js";
import { renderApp, renderDocument, renderDocumentAsync } from "../runtime/index.js";
import type { HeadEntry, PageMeta, RenderResult, ResuxError, ResuxPlugin, RouteContext, RouteMiddlewareResult, RuntimeConfig } from "../runtime/index.js";
import { normalizeRequestHeaders } from "../runtime/request-headers.js";
import {
  describeCompileEnd,
  describeDevBuildStart,
  describeDevIdle,
  logsDevDirty,
  logsDevIdle,
} from "../dev-compile-progress.js";
import { RESUX_IMAGE_MAX_SOURCE_BYTES, RESUX_VIDEO_MAX_SOURCE_BYTES, ResuxMediaFetchError, fetchResuxMediaSource } from "../security/media-fetch.js";
import { isPathWithinBoundary, isRealPathWithinBoundary, prepareSafeFileWriteWithinBoundary, resolveRequestPathWithinBoundary } from "../security/path-boundary.js";
import { createServerHandlerErrorResponse, resolveErrorStatusCode, resolveErrorStatusMessage } from "../server-handler-error.js";
import { spawn } from "node:child_process";
import { readdirSync, realpathSync, statSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { ViteDevServer } from "vite";
import type { ClientPluginManifestRecord, ClientRouteMiddlewareManifestRecord, ComponentDefinition, EventHandler, ResuxRouteMiddleware, ServerMiddleware, VueIslandRenderer } from "../runtime/index.js";

export interface LoadedRouteMiddlewareRecord {
  id: string;
  name: string;
  file: string;
  global: boolean;
  mode: "all" | "server" | "client";
  handler: ResuxRouteMiddleware;
}

export interface LoadedRouteRecord {
  id: string;
  path: string;
  file: string;
  params: string[];
  meta?: PageMeta;
  component: ComponentDefinition;
  match(pathname: string): Record<string, string> | null;
}

export interface LoadedServerHandlerRecord {
  id: string;
  path: string;
  method?: string | null;
  file: string;
  params: string[];
  handler: EventHandler;
  match(pathname: string): Record<string, string> | null;
}

export interface LoadedServerMiddlewareRecord {
  id: string;
  file: string;
  handler: ServerMiddleware;
}

export interface RenderAbort {
  type: "abort";
  message: string;
  statusCode: number;
  middlewareSelfRedirect?: true;
}

export interface RenderRedirect {
  type: "redirect";
  to: string;
  statusCode: number;
}

export type RenderRouteOutcome = RenderResult | RenderRedirect | RenderAbort | null;

export interface ResuxGeneratedImageCacheMetadata {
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

export interface ResuxGeneratedVideoCacheMetadata {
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

export type ResuxImageFit = "cover" | "contain" | "fill" | "inside" | "outside";

export interface RouteRule {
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

export type SharpFactory = (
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

export type ResuxMediaTransformResult = {
  buffer: Buffer;
  contentType: string;
};

export interface ResuxImageRequestOptions {
  width?: number;
  height?: number;
  quality?: number;
  format?: string;
  fit?: ResuxImageFit;
  extraModifiers?: Record<string, string>;
}

export interface ResuxVideoRequestOptions {
  format?: string;
  quality?: number;
}

export type PrerenderAsyncDataPayload = {
  scopes: Record<string, { asyncData?: Record<string, { error: { name: string; message: string } | null }> }>;
};

export interface LoadedManifest {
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

/**
 * Code-unit order, written out instead of left implicit. The default array sort compares strings by code unit too, so
 * this preserves every current ordering exactly; it is explicit so the intent sits in the code, and it is not
 * `localeCompare`, because that would make generated output and cache keys depend on the host's ICU data.
 */
export const compareStrings = (a: string, b: string): number => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

export function getResuxVersion(): string {
  try {
    const fileUrl = typeof import.meta?.url === "string" && !import.meta.url.startsWith("file:///_")
      ? import.meta.url
      : undefined;
    if (fileUrl) {
      const req = createRequire(fileUrl);
      // This module sits one level deeper than the file it was moved out of, so the package root is two up in the source
      // layout (src/server -> package root) and one up in the built layout (dist/server -> package root). Both are
      // tried rather than one guessed: a version that reads "unknown" is the failure this check exists for, and it is
      // silent - a deployed CLI answers every other question correctly.
      for (const specifier of ["../../package.json", "../package.json"]) {
        try {
          const version = (req(specifier) as { version?: string }).version;
          if (typeof version === "string" && version.length > 0) {
            return version;
          }
        } catch {
          // Not at this depth; try the next one.
        }
      }
      return "unknown";
    }
  } catch {}
  return "unknown";
}

export const version = getResuxVersion();

// Dev-server state: set from the CLI, which owns the dev server lifecycle, and read by the rebuild loop below. It lives
// in one const holder rather than in exported `let` bindings, so nothing outside can rebind it and a reader sees the
// whole state in one place. The setters are the only way in.
const devState: {
  activeBuild: Promise<void> | null;
  dirty: boolean;
  revision: number;
  lastBuildSourceMtime: number;
  lastRootEntries: string;
} = { activeBuild: null, dirty: false, revision: 0, lastBuildSourceMtime: 0, lastRootEntries: "" };

/** Set from the CLI, which owns the dev server lifecycle. */
export function setDevBuildDirty(value: boolean): void {
  devState.dirty = value;
}

export const devReloadClients = new Set<ServerResponse>();

export let devHalalOverlayScript = "";
/** Set from the CLI, which resolves the dev overlay. */
export function setDevHalalOverlayScript(value: string): void {
  devHalalOverlayScript = value;
}

export const RESUX_PLACEHOLDER_SVG = `<svg width="96" height="96" viewBox="0 0 96 96" fill="none" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="title desc">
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

export async function importRuntimeModule<T>(specifier: string): Promise<T> {
  return import(specifier) as Promise<T>;
}

export async function runCompilerBuild(
  appRoot: string,
  outDir: string,
  options: BuildOptions,
) {
  const { buildProject } = await importRuntimeModule<typeof import("../compiler/index.js")>("../compiler/index.js");
  return buildProject(appRoot, outDir, options);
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

export const IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable";

export const MEDIA_CACHE_OFF_VALUES = new Set(["false", "0", "off", "no"]);

/**
 * The `cache-control` header for a media response. A value the caller supplied explicitly is honoured: `false`, `0`,
 * `off` and `no` mean do not cache, a positive number or a duration sets the max-age. Absent keeps the path default.
 * The generated-image path parses the same values with parseImageCacheMaxAgeSeconds, so the two cannot drift.
 */
/**
 * The assetMaxAge the performance module was given, or null when the option was not set. A configured value applies to
 * every media response; without one, each case keeps its own default below.
 */
export async function readConfiguredMediaAssetMaxAge(options: {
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

export function resolveMediaCacheControlHeader(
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
export function resolveRequestedMediaCacheHeader(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return undefined;
  }
  return resolveMediaCacheControlHeader(trimmed, true);
}

/** The file's text, or undefined when it cannot be read, which is not evidence that it is unchanged. */
export async function fileContents(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** The files whose change means the dependency tree moved, which a restart picks up and a compile cannot. */
export const DEV_LOCKFILE_NAMES: ReadonlySet<string> = new Set(["package-lock.json", "npm-shrinkwrap.json"]);

export function shouldSkipDevWatch(
  changedPath: string,
  appRoot: string,
  outDir: string,
): boolean {
  const resolved = path.resolve(changedPath);
  // Everything the build writes under public/_resux is output, not source. The font scanner downloads into
  // public/_resux/fonts during a build, and on a cold cache - which is what a CI runner always has - those writes land
  // after the poller took its baseline, so the build's own work read as an edit and one more rebuild followed. The walk
  // uses this predicate, so naming the whole directory here is what closes it; devWatchIgnored covers the watchers.
  const generatedMediaRoots = [
    path.resolve(appRoot, "public", "_resux"),
    path.resolve(appRoot, "app", "public", "_resux"),
    path.resolve(appRoot, "public", "_resux", "generated", "images"),
    path.resolve(appRoot, "public", "_resux", "generated", "videos"),
  ];
  const nitroDir = path.resolve(appRoot, ".nitro");
  const resuxNitroDir = path.resolve(appRoot, ".resux-nitro");
  // The generated tree, by name. devWatchIgnored has always skipped it for the watchers, and the walk has to agree with
  // them about what a source file is. No case reproduces a failure today: a build's writes there are followed by a
  // baseline taken after the build, and nothing else writes into it. So this is consistency, not a fix - its real work
  // is keeping latestSourceMtime and rootEntrySignature from counting a generated tree as source, which is what they did
  // whenever the output directory was configured somewhere else.
  const resuxGeneratedDir = path.resolve(appRoot, ".resux");
  return (
    isPathWithinBoundary(path.resolve(outDir), resolved) ||
    isPathWithinBoundary(resuxGeneratedDir, resolved) ||
    isPathWithinBoundary(nitroDir, resolved) ||
    isPathWithinBoundary(resuxNitroDir, resolved) ||
    generatedMediaRoots.some((root) => isPathWithinBoundary(root, resolved)) ||
    // The build's own temp config, written at the app root and removed again on every compile.
    path.basename(resolved).startsWith(".resux-temp-config-") ||
    // A lockfile is watched for its notice, not for a build: the dev server cannot act on it without a restart, so
    // counting it as source would compile the app for a change the compile cannot see.
    DEV_LOCKFILE_NAMES.has(path.basename(resolved)) ||
    // The dependency tree, including the directory entry itself. devWatchIgnored keeps it out of the events by segment;
    // the walk has to agree, or anything that adds or removes an entry in node_modules - an install, or Vite writing
    // node_modules/.vite on a cold start - moves the directory's own mtime and reads as a source change. That is how a
    // runner compiled the app twice before anyone had edited anything. `.git` for the same reason: a checkout or a
    // commit moves files in there, and none of them is source.
    isPathWithinBoundary(path.join(path.resolve(appRoot), "node_modules"), resolved) ||
    isPathWithinBoundary(path.join(path.resolve(appRoot), ".git"), resolved) ||
    resolved.includes(`${path.sep}node_modules${path.sep}`) ||
    resolved.includes(`${path.sep}dist${path.sep}`) ||
    !isPathWithinBoundary(path.resolve(appRoot), resolved)
  );
}

export function latestSourceMtime(root: string, outDir: string): number {
  let latest = 0;
  const rootPath = path.resolve(root);

  const visit = (current: string): void => {
    if (shouldSkipDevWatch(current, root, outDir) && path.resolve(current) !== rootPath) {
      return;
    }

    let stats;
    try {
      stats = statSync(current);
    } catch {
      return;
    }

    // The root's own mtime is not a source change. A directory's mtime moves when an entry is created or removed in it,
    // and the build writes and deletes a temp config at the app root on every compile (`.resux-temp-config-*.mjs`), so
    // counting it made the poller read the build's own work as an edit: `resux dev` rebuilt every 500 ms forever, with
    // no save and no request in flight. Every real change still shows: a file's mtime, or a subdirectory's when a file
    // is added or removed inside it.
    if (path.resolve(current) !== rootPath) {
      latest = Math.max(latest, stats.mtimeMs);
    }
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

/**
 * The names of the app root's own entries, filtered through the same predicate the watchers use, sorted.
 *
 * A mtime is a maximum, so removing an entry can only lower it. That is why the poller stopped noticing a file deleted at
 * the app root, or a top-level directory renamed away, once the root's own mtime no longer counted: nothing that was left
 * had moved. The set of names catches both, and the build's temp config is excluded by the predicate, so the set stays
 * stable across compiles and cannot re-open the loop the root's mtime used to open.
 */
/**
 * Every source path the tree holds right now, relative to the app root, as the watch predicate sees them.
 *
 * The watcher reports every existing file as an `add` when it starts watching a tree, and each of those events names a
 * file that existed before it started. This set is that fact made checkable: an event for a path still in it is the
 * watcher's first look at a file that was already there, and the one thing the dev server has to tell apart from a
 * save. One walk of the tree, the same walk the poller makes every 500 ms - no timer, and nothing that can be slow.
 */
export function devSourceSnapshot(targets: string[], appRoot: string, outDir: string): Set<string> {
  const snapshot = new Set<string>();
  const visit = (current: string): void => {
    if (shouldSkipDevWatch(current, appRoot, outDir)) {
      return;
    }
    let stats;
    try {
      stats = statSync(current);
    } catch {
      return;
    }
    snapshot.add(devSourceKey(appRoot, current));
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
  // Only the paths the watchers actually cover: a path outside them never produces an event, so an entry for one would
  // sit in the set forever and the first save to it - whenever it came - would be judged by mtime. The watchers and
  // this set have to describe the same tree.
  for (const target of targets) {
    visit(target);
  }
  return snapshot;
}

/** The key a snapshot entry and an event are compared by. Windows reports a path in the case it was created with. */
export function devSourceKey(appRoot: string, candidate: string): string {
  // Both sides resolved, for the same reason the compiler resolves them: a snapshot entry and the event for the same
  // save are compared by this string, and an app root with two spellings (a link, a Windows short name) makes the plain
  // relative climb out of the project, so the entry and its event get different keys and the match never happens. Both
  // sides rather than the root alone: the candidate's spelling comes from whichever watcher produced it, so resolving
  // only the root would move the mismatch instead of removing it. This runs per filesystem event, not per import.
  const relative = path.relative(resolvedPath(appRoot), resolvedPath(candidate));
  return process.platform === "win32" ? relative.toLowerCase() : relative;
}

export function rootEntrySignature(root: string, outDir: string): string {
  let entries: string[];
  try {
    entries = readdirSync(root);
  } catch {
    return "";
  }
  return entries
    .filter((entry) => !shouldSkipDevWatch(path.join(root, entry), root, outDir))
    // An explicit comparator: a bare sort() is implementation-defined for anything but ASCII, and this string is compared
    // against the previous build's, so two orderings of the same names would read as a change.
    .sort((left, right) => left.localeCompare(right))
    .join("\n");
}

export function requestOriginFromHeaders(request: IncomingMessage): string {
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

/**
 * The port the media endpoints may treat as this server's own loopback origin, or undefined when they may not.
 *
 * It used to be `request.socket.localPort`, which is set in every process, so any request that named
 * `127.0.0.1:<this server's port>` made the server fetch itself - and `x-forwarded-host` let a request name it. What it
 * claims now is narrower: this connection arrived on the loopback interface, and the port matches the one it arrived
 * on. See the comment on the body for what that does and does not cover.
 */
/**
 * The origin the app says it is served from, from the manifest's `siteOrigin`. Configuration, so it is the same in every
 * process and no header can move it. A manifest that cannot be read leaves it undefined, which keeps the request-derived
 * origin - the behaviour before this field existed - rather than failing a media request over a missing file.
 */
async function resolveConfiguredSiteOrigin(options: { outDir: string; dev?: boolean }): Promise<string | undefined> {
  try {
    const manifest = await importManifest(options.outDir, options.dev === true);
    const value = (manifest as { siteOrigin?: string | null }).siteOrigin;
    return typeof value === "string" && value.length > 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The port of an origin that is itself loopback, or undefined for any other origin. */
function loopbackPortOf(origin: string): number | undefined {
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return undefined;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "::1" || host.startsWith("127.");
  if (!loopback) {
    return undefined;
  }
  if (parsed.port) {
    return Number(parsed.port);
  }
  return parsed.protocol === "https:" ? 443 : 80;
}

/** @internal */
export function mediaLoopbackPort(
  configuredOrigin: string | undefined,
  request: IncomingMessage,
  dev: boolean | undefined,
): number | undefined {
  // A configured origin decides it. The app knows its own origin; when it says so, a loopback target is trusted only if
  // the app itself is served from loopback, and nothing the request carries can widen that.
  if (configuredOrigin !== undefined) {
    return loopbackPortOf(configuredOrigin);
  }
  // With no configured origin the server does not know its own, so the carve-out is left to a development server, which
  // is the only shape that serves its own assets over loopback. Keying it to the socket alone is wrong: behind a reverse
  // proxy on the same host - nginx, Caddy, a tunnel agent - every production request arrives on 127.0.0.1, so
  // `localAddress` is loopback for all of them. The socket check stays as a second condition because it is cheap and it
  // is true: this connection really did arrive on the loopback interface.
  if (dev !== true) {
    return undefined;
  }
  const localAddress = request.socket.localAddress ?? "";
  const loopback = localAddress === "::1" || localAddress.startsWith("127.");
  return loopback ? request.socket.localPort ?? undefined : undefined;
}

export function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) {
    return value[0]?.split(",")[0]?.trim();
  }
  return value?.split(",")[0]?.trim();
}

/**
 * A header as one string, without splitting on commas. A cookie header separates its cookies with semicolons and a value
 * may carry a comma of its own, which `firstHeaderValue` would truncate into a different cookie.
 */
function rawHeaderValue(value: string | string[] | undefined): string | undefined {
  const joined = Array.isArray(value) ? value.join("; ") : value;
  const trimmed = joined?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * The deployment-protection bypass secret, when the platform gave this build one.
 *
 * With preview protection on, Vercel answers a request that carries no session with its login page - including a request
 * a function makes to its own deployment. Turning on "Protection Bypass for Automation" gives the project
 * `VERCEL_AUTOMATION_BYPASS_SECRET`, and this header is how a build, a smoke test or a check with no browser reads the
 * deployment it just made. It is sent to the app's own origin only.
 */
function deploymentProtectionBypassSecret(): string | undefined {
  const value = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Whether the media fetch for this request will carry the visitor's credentials to the source.
 *
 * It does exactly when the source is the app's own origin and the request brought something to carry: the visitor's
 * cookie header, or the deployment's automation bypass secret. That is the same origin check, on the same pair, that
 * `headersForHop` applies to every hop - so this reports what the fetch will do rather than what it might.
 *
 * What it is for: the answer to a credentialed fetch is the visitor's, not the public's. The transform URL carries no
 * per-visitor part, so whoever reads the page can ask for the same one, and an entry keyed by the transform alone is an
 * entry anyone is answered from. A credentialed answer is therefore neither written to that cache nor marked publicly
 * cacheable.
 */
export function mediaFetchCarriesCredentials(
  request: IncomingMessage,
  requestOrigin: string,
  sourceUrl: URL | null,
): boolean {
  if (!sourceUrl) {
    return false;
  }
  if (!rawHeaderValue(request.headers.cookie) && !deploymentProtectionBypassSecret()) {
    return false;
  }
  try {
    return sourceUrl.origin === new URL(requestOrigin).origin;
  } catch {
    return false;
  }
}

export async function fetchMediaSourceOrRespond(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  kind: "image" | "video",
  trustedLoopbackPort?: number,
) {
  try {
    return await fetchResuxMediaSource(sourceUrl, {
      requestOrigin,
      accept: firstHeaderValue(request.headers.accept),
      maxBytes: kind === "image" ? RESUX_IMAGE_MAX_SOURCE_BYTES : RESUX_VIDEO_MAX_SOURCE_BYTES,
      trustedLoopbackPort,
      // A source on the app's own origin is fetched as the visitor who asked for it: the same cookie header the browser
      // sent here, and the deployment's bypass secret when the platform gave this build one. Both are held back from any
      // other origin by the fetch itself.
      cookie: rawHeaderValue(request.headers.cookie),
      bypassSecret: deploymentProtectionBypassSecret(),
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

export function respondMediaJsonError(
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

export async function fetchAndTransformMediaSource(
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
  transformFailureMessage: string | (() => string),
  fallbackContentType: string,
  fallbackUrl: URL | null = null,
  trustedLoopbackPort?: number,
): Promise<{ body: Buffer; contentType: string } | null> {
  const upstream = await fetchMediaSourceOrRespond(
    request,
    response,
    sourceUrl,
    requestOrigin,
    kind,
    trustedLoopbackPort,
  );
  if (!upstream) {
    return null;
  }
  if (!upstream.response.ok) {
    if (fallbackUrl && await serveResuxImageFallback(request, response, fallbackUrl, requestOrigin, trustedLoopbackPort)) {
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
    if (fallbackUrl && await serveResuxImageFallback(request, response, fallbackUrl, requestOrigin, trustedLoopbackPort)) {
      return null;
    }
    respondMediaJsonError(
      response,
      501,
      typeof transformFailureMessage === "function" ? transformFailureMessage() : transformFailureMessage,
    );
    return null;
  }

  return {
    body: transformed?.buffer ?? sourceBuffer,
    contentType: transformed?.contentType ?? sourceContentType ?? fallbackContentType,
  };
}

export function fetchAndTransformImageSource(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  options: ResuxImageRequestOptions,
  fallbackUrl: URL | null,
  trustedLoopbackPort?: number,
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
    // Read at failure time: sharp is loaded inside the transform, so before that runs there is no reason to report.
    () => sharpFactoryLoadError ?? "Image transform failed. Verify source format and requested modifiers.",
    "application/octet-stream",
    fallbackUrl,
    trustedLoopbackPort,
  );
}

/**
 * The fallback an image request may name. Only this origin is fetched, so a request cannot turn the endpoint into a
 * proxy for another host. A relative path resolves against the request origin; an absolute URL has to match it.
 */
export function resolveResuxImageFallback(rawFallback: string | null, requestOrigin: string): URL | null {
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
export async function serveResuxImageFallback(
  request: IncomingMessage,
  response: ServerResponse,
  fallbackUrl: URL,
  requestOrigin: string,
  trustedLoopbackPort?: number,
): Promise<boolean> {
  // The fallback goes through the same fetch the source path uses, not a fetch of its own. That is what closes the
  // class rather than the case: the fallback URL is resolved against an origin the request supplies through
  // `x-forwarded-host`, so validating it once and then fetching it again would leave the redirect and the second DNS
  // answer outside the check. fetchResuxMediaSource validates every hop, pins the addresses it validated, drops the
  // loopback carve-out after the first hop, and caps the body - the source path's rules, which the fallback used to
  // skip entirely.
  let fetched;
  try {
    fetched = await fetchResuxMediaSource(fallbackUrl, {
      requestOrigin,
      accept: "image/*",
      maxBytes: RESUX_IMAGE_MAX_SOURCE_BYTES,
      // The bound this fetch had before it went through the guard: a fallback that never answers must not hold the
      // image response for the guard's 30-second default.
      timeoutMs: 5_000,
      trustedLoopbackPort,
      // The fallback is usually the app's own placeholder, so it is fetched with the same credentials the source path
      // uses - the visitor's cookies and the deployment's bypass secret - and only towards the app's own origin.
      cookie: rawHeaderValue(request.headers.cookie),
      bypassSecret: deploymentProtectionBypassSecret(),
    });
  } catch {
    // Not a URL this endpoint may fetch, or not one it could reach: fall through so the caller reports the real error.
    return false;
  }
  if (!fetched.response.ok) {
    return false;
  }
  const body = fetched.body ?? Buffer.alloc(0);
  if (body.length === 0) {
    return false;
  }
  response.writeHead(200, {
    "content-type": fetched.response.headers.get("content-type") ?? "application/octet-stream",
    // The fallback is fetched with the same credentials as the source, so its bytes can be a signed-in visitor's too.
    "cache-control": mediaFetchCarriesCredentials(request, requestOrigin, fallbackUrl)
      ? "no-store"
      : "public, max-age=60",
    "x-resux-image-fallback": "1",
    vary: "Accept",
  });
  if ((request.method ?? "GET") === "HEAD") {
    response.end();
    return true;
  }
  response.end(body);
  return true;
}

export function fetchAndTransformVideoSource(
  request: IncomingMessage,
  response: ServerResponse,
  sourceUrl: URL,
  requestOrigin: string,
  options: ResuxVideoRequestOptions,
  sourceIdentity: string,
  trustedLoopbackPort?: number,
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
    null,
    trustedLoopbackPort,
  );
}

/**
 * A path the server cannot read is a bad request, not a page. Percent-encoding that is not valid UTF-8 (%ff, a lone
 * %) used to throw out of the route matcher as a 500, and an encoded control character (%00, %0a) reached a page as a
 * route param. No route means either, so both answer 400 before routing.
 */
export function isWellFormedRequestPath(pathname: string): boolean {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }
  return !/[\u0000-\u001f\u007f]/.test(decoded);
}

export async function handleRequest(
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

    if (requestUrl.pathname === "/__resux/error") {
      await serveErrorPayload(request, response, requestOrigin, options);
      return;
    }

    if (requestUrl.pathname === "/__resux/image") {
      const siteOrigin = await resolveConfiguredSiteOrigin(options);
      await serveResuxImage(request, response, requestUrl, siteOrigin ?? requestOrigin, { ...options, siteOrigin });
      return;
    }

    if (requestUrl.pathname === "/__resux/video") {
      const siteOrigin = await resolveConfiguredSiteOrigin(options);
      await serveResuxVideo(request, response, requestUrl, siteOrigin ?? requestOrigin, { ...options, siteOrigin });
      return;
    }

    if (requestUrl.pathname.startsWith("/_resux/generated/images/")) {
      const siteOrigin = await resolveConfiguredSiteOrigin(options);
      await serveGeneratedResuxImage(
        request,
        response,
        requestUrl,
        siteOrigin ?? requestOrigin,
        options.appRoot,
        options.dev,
        siteOrigin,
      );
      return;
    }

    if (requestUrl.pathname.startsWith("/_resux/generated/videos/")) {
      const siteOrigin = await resolveConfiguredSiteOrigin(options);
      await serveGeneratedResuxVideo(
        request,
        response,
        requestUrl,
        siteOrigin ?? requestOrigin,
        options.appRoot,
        options.dev,
        siteOrigin,
      );
      return;
    }

    if (requestUrl.pathname.startsWith("/__resux/")) {
      if (devState.activeBuild) {
        await devState.activeBuild;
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

export function warnPrerenderedAsyncDataErrors(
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

export function safeParseRequestUrl(rawUrl: string | undefined, requestOrigin: string): URL | null {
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

export function serveResuxPlaceholderAsset(response: ServerResponse): void {
  response.writeHead(200, {
    "content-type": "image/svg+xml; charset=utf-8",
    "cache-control": "public, max-age=31536000, immutable",
  });
  response.end(RESUX_PLACEHOLDER_SVG);
}

/**
 * The app's error component, rendered with the error it was given. The document answer and the in-place payload answer
 * are the same render: a page that raises an error while the reader is looking at it asks for this and swaps the result
 * in, so the two can never drift apart.
 */
async function renderErrorComponent(
  options: {
    dev: boolean;
    buildOptions: BuildOptions;
  },
  manifest: LoadedManifest,
  errorComponent: ComponentDefinition,
  errorPayload: ResuxError & { statusCode: number; statusMessage: string; message: string },
  statusCode: number,
  requestHeaders?: Record<string, string>,
) {
  return renderApp({
    app: manifest.app,
    page: errorComponent,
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
}

/** A page's error object is small. Anything past this is refused rather than buffered, so a POST cannot grow a server's
 * memory by asking it to render an error page. */
const ERROR_PAYLOAD_MAX_BYTES = 8 * 1024;

async function readBoundedErrorPayload(
  request: IncomingMessage,
): Promise<Record<string, unknown> | "too-large"> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk as Buffer);
    size += buffer.length;
    if (size > ERROR_PAYLOAD_MAX_BYTES) {
      return "too-large";
    }
    chunks.push(buffer);
  }
  if (!chunks.length) {
    return {};
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * The app's error page as a payload, for a page that raises an error while the reader is looking at it. The browser
 * asks for this and swaps the result in, so the URL does not change and the reader is not sent to a page they did not
 * navigate to. A failed navigation is different: that one moves the URL to the page that failed to load.
 */
export async function serveErrorPayload(
  request: IncomingMessage,
  response: ServerResponse,
  requestOrigin: string,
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
  if (request.method !== "POST") {
    response.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
    response.end(JSON.stringify({ error: "An error payload is asked for with POST." }));
    return;
  }
  const record = await readBoundedErrorPayload(request);
  if (record === "too-large") {
    response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ error: "The error payload is too large." }));
    return;
  }
  const statusCode = Number(record.statusCode) || 500;
  // The page's own reason phrase wins over the status code's: a 404 that says "This product has moved" must not
  // render the generic "Not Found" the reason phrase would give it.
  const statusMessage = typeof record.statusMessage === "string" && record.statusMessage.trim()
    ? record.statusMessage.trim()
    : resolveErrorStatusMessage(statusCode);
  const message = typeof record.message === "string" ? record.message : "";
  // The same headers the request carried, so a page rendered for a client that asked for JSON is rendered the same way
  // it would have been on the server.
  const requestHeaders = normalizeRequestHeaders(request.headers);
  const error = Object.assign(new Error(message || statusMessage), { statusMessage });
  const errorPayload = createErrorPayload(error, statusCode, statusMessage, options.dev);

  try {
    const manifest = await importManifest(options.outDir, options.dev);
    if (!manifest.errorComponent) {
      response.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      response.end(JSON.stringify({ error: "This app has no error page." }));
      return;
    }
    const rendered = await renderErrorComponent(options, manifest, manifest.errorComponent, errorPayload, statusCode, requestHeaders);
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({
      html: rendered.html,
      head: rendered.head,
      payload: rendered.payload,
      statusCode,
      statusMessage,
    }));
  } catch {
    response.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify({ error: "The error page could not be rendered." }));
  }
}

export async function serveErrorDocument(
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
      const rendered = await renderErrorComponent(options, manifest, manifest.errorComponent, errorPayload, statusCode, requestHeaders);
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

export async function serveHealthCheck(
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

  // The manifest this answers from is the one the handler serves pages from, loaded the same way it loads it. Reading
  // manifest.json off the disk instead made the health check depend on a build file the deploy does not always ship:
  // the endpoint whose job is to report whether a deploy is healthy answered 500 with ENOENT on a site whose pages were
  // serving fine.
  const manifest = await importManifest(options.outDir, options.dev);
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
    // The build options are on the request options, so the same two answers the build recorded come from the process
    // that is answering rather than from a file.
    features: {
      vite: options.buildOptions.vite ?? (options.dev ? "dev" : "build"),
      server: options.buildOptions.server ?? (options.dev ? "modules" : "bundle"),
    },
  };

  response.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

// The path prefix server/api is mounted at.
export function isApiRoutePath(pathname: string | undefined): boolean {
  if (!pathname) {
    return false;
  }
  return pathname === "/api" || pathname.startsWith("/api/");
}

export function createErrorPayload(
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

export function serializeErrorCause(cause: unknown): unknown {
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

export function escapeHtmlText(value: string): string {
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
export function errorDebugEnabled(dev: boolean): boolean {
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
export function wantsHtmlErrorPage(requestHeaders: Record<string, string> | undefined): boolean {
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

export function wantsJsonErrorBody(requestHeaders: Record<string, string> | undefined): boolean {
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

export async function serveRoutePayload(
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

export const RESUX_IMAGE_SUPPORTED_FORMATS = new Set([
  "avif",
  "gif",
  "jpeg",
  "jpg",
  "png",
  "webp",
]);

export let sharpFactoryPromise: Promise<SharpFactory | null> | null = null;

export let sharpFactoryLoadError: string | null = null;

export const RESUX_VIDEO_SUPPORTED_FORMATS = new Set([
  "mp4",
  "webm",
]);

export let ffmpegBinaryPromise: Promise<string | null> | null = null;

export let ffmpegBinaryLoadError: string | null = null;

export let ffmpegTransformLastError: string | null = null;

export function normalizeImageFormat(value: string | null): string | undefined {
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

export const RESUX_IMAGE_AVAILABLE_FORMATS = "webp, avif, png, jpeg, gif";

export const RESUX_IMAGE_AVAILABLE_FITS = ["cover", "contain", "fill", "inside", "outside"];

export const RESUX_IMAGE_WIDTH_RANGE = { min: 1, max: 8192 };

export const RESUX_IMAGE_QUALITY_RANGE = { min: 1, max: 100 };

export const RESUX_VIDEO_AVAILABLE_FORMATS = "mp4, webm";

export const RESUX_VIDEO_ACCEPTED_PARAMETERS = "src (or url), f (or format), q (or quality), cache (or c)";

/**
 * Reserved media keys the video endpoint does not honour. It has no resize, crop or fallback path, so a request that
 * asks for one would otherwise answer 200 with bytes that ignore the parameter. Refused instead, so the answer cannot
 * claim a transform that did not happen.
 */
export const RESUX_VIDEO_UNSUPPORTED_QUERY_KEYS = [
  "original",
  "fallback",
  "w",
  "width",
  "h",
  "height",
  "fit",
  "mode",
] as const;

export const RESUX_VIDEO_QUALITY_RANGE = { min: 144, max: 4320 };

export const RESUX_IMAGE_CACHE_ACCEPTED = "seconds (e.g. 86400), a duration (1h, 2d), or true/false";

export const RESUX_MEDIA_RESERVED_QUERY_KEYS = [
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
export function readExplicitMediaParam(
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
export function resolveExplicitMediaInteger(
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

export function resolveRequestedImageFormat(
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

export function resolveRequestedImageFit(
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

export function resolveRequestedVideoFormat(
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

export function resolveRequestedVideoQuality(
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

export function resolveRequestedImageCache(params: URLSearchParams): { error?: string } {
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
export function findMisspelledMediaKey(params: URLSearchParams, label: string): string | undefined {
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

export function resolveImageTransformQuery(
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

export function resolveVideoTransformQuery(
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

export function normalizeImageFit(value: string | null): ResuxImageFit | undefined {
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

export function parseFormatFromContentType(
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

export function mimeTypeFromImageFormat(format: string): string {
  if (format === "jpeg") {
    return "image/jpeg";
  }
  return `image/${format}`;
}

export function normalizeVideoFormat(value: string | null): string | undefined {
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

export function inferVideoFormatFromSource(value: string | undefined): string | undefined {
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

export function mimeTypeFromVideoFormat(format: string): string {
  if (format === "mp4") {
    return "video/mp4";
  }
  if (format === "webm") {
    return "video/webm";
  }
  return "application/octet-stream";
}

export function shouldTransformVideo(options: ResuxVideoRequestOptions): boolean {
  return Boolean(options.format || options.quality);
}

export async function resolveFfmpegBinary(): Promise<string | null> {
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

export function buildFfmpegVideoArgs(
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

export async function transformResuxVideo(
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

export function shouldTransformImage(options: ResuxImageRequestOptions): boolean {
  return Boolean(
    options.width
    || options.height
    || options.quality
    || options.format,
  );
}

export function shouldConvertImageFormat(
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

export function resolveResuxImageSource(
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

export async function loadSharpFactory(): Promise<SharpFactory | null> {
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
      // A deployment that did not carry the optimizer must say what to do about it: this route is reachable in every
      // app, and an app that never asked for images ships without sharp on purpose. The two ways out are the two causes:
      // the packages are not installed where the deploy copies from, or nothing in the app ever asked for an image. The
      // component named is the one this framework ships - <ResuxImage> was named here and is not a tag Resux renders, so
      // a reader following this message got an unknown element instead of an image.
      sharpFactoryLoadError =
        "This deployment does not carry the Resux image optimizer (sharp), so an image request that asks for a "
        + "transform cannot be served. Add sharp as a dependency of the app, or hoist the optimizer's packages with "
        + `public-hoist-pattern[] in .npmrc, and deploy again: the build carries them for an app that renders images `
        + `through <ResuxImg> or useResuxImage(). (${message})`;
      return null;
    }
  })();

  return sharpFactoryPromise;
}

export async function transformResuxImage(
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
  } catch (error) {
    // The caller turns a null into one sentence for the user; this is how to find out which step produced it.
    if (process.env.RESUX_IMAGE_DEBUG) {
      console.error("[image-debug] transform failed:", error instanceof Error ? error.message : String(error));
    }
    return null;
  }
}

export function normalizeImageQuality(quality: number | undefined): number | undefined {
  if (!Number.isFinite(quality)) {
    return undefined;
  }
  return Math.min(100, Math.max(1, Math.round(quality as number)));
}

export const RESUX_IMAGE_RESERVED_QUERY_KEYS = new Set([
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

export function parseImageExtraModifiers(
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

export function parseImageCacheMaxAgeSeconds(value: string | null): number | undefined {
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

// Deliberately duplicated in src/runtime/index.ts: this is 20 lines of pure string parsing, and sharing it would put
// a module on the client runtime's import path - the browser bundle. A deliberate choice for bundle size; do not
// "fix" it by moving it into a shared module.
export function inferImageExtensionFromSource(value: string | undefined): string | undefined {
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

export function createImageTransformSignature(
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

export function hashImageSignature(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash += (hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function createGeneratedImageRoutePath(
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

export function createVideoTransformSignature(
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

export function createGeneratedVideoRoutePath(
  source: string,
  format: string | undefined,
  quality: number | undefined,
): string {
  const extension = format ?? inferVideoFormatFromSource(source) ?? "mp4";
  const signature = createVideoTransformSignature(source, format, quality);
  const digest = hashImageSignature(signature);
  return `/_resux/generated/videos/${digest}.${extension}`;
}

export function resolveGeneratedMediaDiskPath(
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

export function resolveGeneratedImageDiskPath(
  appRoot: string,
  pathname: string,
): { filePath: string; relativePath: string } | null {
  return resolveGeneratedMediaDiskPath(appRoot, pathname, "images");
}

export function resolveGeneratedVideoDiskPath(
  appRoot: string,
  pathname: string,
): { filePath: string; relativePath: string } | null {
  return resolveGeneratedMediaDiskPath(appRoot, pathname, "videos");
}

export function generatedMediaCacheTiming(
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

export async function serveGeneratedMediaCacheHit(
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

export async function writeGeneratedMediaCache(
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

export async function tryServeGeneratedMediaCache(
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

/**
 * A deploy can hand the server a filesystem it cannot write to: a hardened container, a distroless image, a function
 * runtime that never announced itself through the environment. The generated-media cache is an optimisation, not a
 * requirement, so a write that fails because the filesystem will not take one serves the transform statelessly instead
 * of failing the request. Only the codes that mean "this filesystem will not accept a write" are treated this way: a
 * full disk and a missing path still throw, because those mean something else.
 */
const UNWRITABLE_CACHE_CODES = new Set(["EACCES", "EROFS", "ENOTDIR"]);
let generatedMediaCacheUnavailableReported = false;

function unwritableCacheCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && UNWRITABLE_CACHE_CODES.has(code) ? code : null;
}

function reportGeneratedMediaCacheUnavailable(code: string, appRoot: string): void {
  if (generatedMediaCacheUnavailableReported) {
    return;
  }
  generatedMediaCacheUnavailableReported = true;
  console.warn(
    `[resux] Warning: the generated-media cache under ${appRoot} cannot be written (${code}), so every generated-media `
    + "request is transformed again instead of being served from disk. Point the cache at a writable directory, or keep "
    + "a CDN cache in front of these URLs.",
  );
}

export async function respondWithGeneratedMedia(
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

  let cacheStored = Boolean(cacheMaxAgeSeconds);
  if (cacheMaxAgeSeconds) {
    try {
      await writeGeneratedMediaCache(
        appRoot,
        filePath,
        metadataPath,
        body,
        createMetadata(expiresAt),
      );
    } catch (error) {
      const code = unwritableCacheCode(error);
      if (!code) {
        throw error;
      }
      cacheStored = false;
      reportGeneratedMediaCacheUnavailable(code, appRoot);
    }
  }

  response.writeHead(200, {
    "content-type": contentType,
    "cache-control": cacheMaxAgeSeconds
      ? `public, max-age=${responseMaxAge}`
      : "no-store",
    "x-resux-cache": cacheMaxAgeSeconds ? (cacheStored ? "miss" : "stateless") : "bypass",
    vary: "Accept",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(body);
}

export async function serveGeneratedMediaCacheOrSource<TMetadata extends { expiresAt: number }>(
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

/**
 * The fields a generated-media cache entry has to carry to be usable, whichever media it describes. Image and video
 * entries hold the same header and the same source fingerprint, so both are read and checked here once.
 */
interface GeneratedMediaCacheMetadataFields {
  version: number;
  key: string;
  expiresAt: number;
  sourceMtimeMs?: number;
  sourceSize?: number;
}

async function readGeneratedMediaMetadata<T extends GeneratedMediaCacheMetadataFields>(
  metadataPath: string,
): Promise<T | null> {
  if (!(await exists(metadataPath))) {
    return null;
  }
  try {
    const payload = JSON.parse(await readFile(metadataPath, "utf8")) as T;
    if (!payload || payload.version !== 1) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function generatedMediaMetadataValid(
  metadata: GeneratedMediaCacheMetadataFields,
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

export async function readGeneratedImageMetadata(
  metadataPath: string,
): Promise<ResuxGeneratedImageCacheMetadata | null> {
  return readGeneratedMediaMetadata<ResuxGeneratedImageCacheMetadata>(metadataPath);
}

export async function readGeneratedVideoMetadata(
  metadataPath: string,
): Promise<ResuxGeneratedVideoCacheMetadata | null> {
  return readGeneratedMediaMetadata<ResuxGeneratedVideoCacheMetadata>(metadataPath);
}

export function generatedImageMetadataValid(
  metadata: ResuxGeneratedImageCacheMetadata,
  key: string,
  now: number,
  sourceInfo: { mtimeMs: number; size: number } | null,
): boolean {
  return generatedMediaMetadataValid(metadata, key, now, sourceInfo);
}

export function generatedVideoMetadataValid(
  metadata: ResuxGeneratedVideoCacheMetadata,
  key: string,
  now: number,
  sourceInfo: { mtimeMs: number; size: number } | null,
): boolean {
  return generatedMediaMetadataValid(metadata, key, now, sourceInfo);
}

export async function resolveLocalSourceFileInfo(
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

/**
 * The 405 for a media request that is neither GET nor HEAD, answered here because all four media entry points refuse the
 * same way. Returns true when it answered.
 */
function rejectNonReadMethod(request: IncomingMessage, response: ServerResponse): boolean {
  const method = request.method ?? "GET";
  if (method === "GET" || method === "HEAD") {
    return false;
  }
  response.writeHead(405, {
    "content-type": "text/plain; charset=utf-8",
    allow: "GET, HEAD",
  });
  response.end("Method Not Allowed");
  return true;
}

/** The src or url a media request named, or the empty string when it named neither. */
function readMediaSourceParam(requestUrl: URL): string {
  return requestUrl.searchParams.get("src") ?? requestUrl.searchParams.get("url") ?? "";
}

/** The 404 for a generated media path this app never wrote, which is what a made-up path gets. */
function respondMediaNotFound(response: ServerResponse): void {
  response.writeHead(404, {
    "content-type": "text/plain; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end("Not found");
}

/**
 * The stored copy of a generated file, for a request that asked for no transform: 404 when it was never generated,
 * otherwise its bytes with the day-long cache a generated file gets.
 */
async function serveStoredMediaFile(
  response: ServerResponse,
  filePath: string,
  method: string,
): Promise<void> {
  if (!(await exists(filePath))) {
    respondMediaNotFound(response);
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
}

/** The 400 for a src/url that is missing or is not an absolute path or http(s) URL. */
function respondMediaSourceError(response: ServerResponse, kind: "image" | "video"): void {
  response.writeHead(400, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(
    JSON.stringify({
      error: `Generated ${kind} requests require "src" (or "url") with an absolute path or http(s) URL.`,
    }),
  );
}

export async function serveResuxImage(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  serverOptions: { outDir: string; dev?: boolean; siteOrigin?: string },
): Promise<void> {
  // Read before `options` below is rebound to the transform options: this is the handler's context, not the transform.
  const loopbackPort = mediaLoopbackPort(serverOptions.siteOrigin, request, serverOptions.dev);
  if (rejectNonReadMethod(request, response)) {
    return;
  }
  const method = request.method ?? "GET";

  const sourceParam = readMediaSourceParam(requestUrl);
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
    loopbackPort,
  );
  if (!media) {
    return;
  }
  const { body, contentType } = media;
  // A fetch that carried the visitor's credentials produced the visitor's bytes, and this URL is the same for every
  // visitor, so the answer is not the public's to cache.
  const cacheControl = mediaFetchCarriesCredentials(request, requestOrigin, sourceUrl)
    ? "no-store"
    : resolveMediaCacheControlHeader(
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

export async function serveGeneratedResuxImage(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  appRoot: string,
  dev?: boolean,
  siteOrigin?: string,
): Promise<void> {
  const loopbackPort = mediaLoopbackPort(siteOrigin, request, dev);
  if (rejectNonReadMethod(request, response)) {
    return;
  }
  const method = request.method ?? "GET";

  const resolvedDiskPath = resolveGeneratedImageDiskPath(appRoot, requestUrl.pathname);
  if (!resolvedDiskPath) {
    respondMediaNotFound(response);
    return;
  }
  const { filePath, relativePath } = resolvedDiskPath;
  const metadataPath = `${filePath}.meta.json`;

  const sourceParam = readMediaSourceParam(requestUrl);
  const originalSourceParam = requestUrl.searchParams.get("original") ?? "";
  const sourceCandidate = originalSourceParam.trim() || sourceParam;
  const cacheRaw = requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c");
  const cacheMaxAgeSeconds = parseImageCacheMaxAgeSeconds(cacheRaw);

  if (!sourceCandidate) {
    await serveStoredMediaFile(response, filePath, method);
    return;
  }

  const sourceUrl = resolveResuxImageSource(sourceCandidate, requestOrigin);
  if (!sourceUrl) {
    respondMediaSourceError(response, "image");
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

  // Nothing a credentialed fetch produced is written to the shared cache: the entry is keyed by the transform alone,
  // so an entry one visitor's session produced would answer the next request that has no session at all.
  const credentialed = mediaFetchCarriesCredentials(request, requestOrigin, sourceUrl);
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
    credentialed ? undefined : cacheMaxAgeSeconds,
    now,
    credentialed ? undefined : resolveRequestedMediaCacheHeader(cacheRaw),
    () => readGeneratedImageMetadata(metadataPath),
    (metadata) => generatedImageMetadataValid(metadata, cacheKey, now, sourceInfo),
    () => fetchAndTransformImageSource(
      request,
      response,
      sourceUrl,
      requestOrigin,
      options,
      resolveResuxImageFallback(requestUrl.searchParams.get("fallback"), requestOrigin),
      loopbackPort,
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

export async function serveResuxVideo(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  serverOptions: { outDir: string; dev?: boolean; siteOrigin?: string },
): Promise<void> {
  const loopbackPort = mediaLoopbackPort(serverOptions.siteOrigin, request, serverOptions.dev);
  if (rejectNonReadMethod(request, response)) {
    return;
  }
  const method = request.method ?? "GET";

  const sourceParam = readMediaSourceParam(requestUrl);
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
    loopbackPort,
  );
  if (!media) {
    return;
  }
  const { body, contentType } = media;
  // A fetch that carried the visitor's credentials produced the visitor's bytes, and this URL is the same for every
  // visitor, so the answer is not the public's to cache.
  const cacheControl = mediaFetchCarriesCredentials(request, requestOrigin, sourceUrl)
    ? "no-store"
    : resolveMediaCacheControlHeader(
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

export async function serveGeneratedResuxVideo(
  request: IncomingMessage,
  response: ServerResponse,
  requestUrl: URL,
  requestOrigin: string,
  appRoot: string,
  dev?: boolean,
  siteOrigin?: string,
): Promise<void> {
  const loopbackPort = mediaLoopbackPort(siteOrigin, request, dev);
  if (rejectNonReadMethod(request, response)) {
    return;
  }
  const method = request.method ?? "GET";

  const resolvedDiskPath = resolveGeneratedVideoDiskPath(appRoot, requestUrl.pathname);
  if (!resolvedDiskPath) {
    respondMediaNotFound(response);
    return;
  }
  const { filePath, relativePath } = resolvedDiskPath;
  const metadataPath = `${filePath}.meta.json`;

  const sourceParam = readMediaSourceParam(requestUrl);
  const sourceCandidate = sourceParam.trim();
  const cacheRaw = requestUrl.searchParams.get("cache") ?? requestUrl.searchParams.get("c");
  const cacheMaxAgeSeconds = parseImageCacheMaxAgeSeconds(cacheRaw);

  if (!sourceCandidate) {
    await serveStoredMediaFile(response, filePath, method);
    return;
  }

  const sourceUrl = resolveResuxImageSource(sourceCandidate, requestOrigin);
  if (!sourceUrl) {
    respondMediaSourceError(response, "video");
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

  // The same rule as the generated-image path: a credentialed fetch leaves no entry another request is answered from.
  const credentialed = mediaFetchCarriesCredentials(request, requestOrigin, sourceUrl);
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
    credentialed ? undefined : cacheMaxAgeSeconds,
    now,
    credentialed ? undefined : resolveRequestedMediaCacheHeader(cacheRaw),
    () => readGeneratedVideoMetadata(metadataPath),
    (metadata) => generatedVideoMetadataValid(metadata, cacheKey, now, sourceInfo),
    () => fetchAndTransformVideoSource(
      request,
      response,
      sourceUrl,
      requestOrigin,
      options,
      sourceParam || sourceUrl.pathname,
      loopbackPort,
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

export function applyDefaultSecurityHeaders(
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

export function setHeaderIfUnset(
  response: ServerResponse,
  name: string,
  value: string,
): void {
  if (!response.hasHeader(name)) {
    response.setHeader(name, value);
  }
}

export async function renderRoute(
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

export function resolveManifestPlugins(manifest: LoadedManifest): ResuxPlugin[] {
  return manifest.resuxPlugins ?? manifest.plugins ?? [];
}

export const MIDDLEWARE_REDIRECT_CHAIN_LIMIT = 10;

export function redirectRepeatsRequest(requestUrl: URL, target: string): boolean {
  try {
    const next = new URL(target, requestUrl);
    // Fragments never reach the server; query changes can make the next request succeed.
    return next.origin === requestUrl.origin && next.pathname === requestUrl.pathname && next.search === requestUrl.search;
  } catch {
    return false;
  }
}

export const checkedMiddlewareRedirectStarts = new Set<string>();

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

export async function runRouteMiddleware(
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

export async function runServerMiddleware(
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

export function normalizeMiddlewareNames(value: unknown): string[] {
  if (!value) {
    return [];
  }
  return (Array.isArray(value) ? value : [value]).map((name) => String(name));
}

export function normalizeMiddlewareResult(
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

export function isPriorityImagePreloadLinkRecord(link: Record<string, string>): boolean {
  return (
    String(link.rel ?? "").trim().toLowerCase() === "preload"
    && String(link.as ?? "").trim().toLowerCase() === "image"
  );
}

export function prioritizeHeadImagePreloads(head: HeadEntry | undefined): void {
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

export function withPrioritizedHeadImagePreloads(result: RenderResult): RenderResult {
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

export function promoteDocumentImagePreloads(html: string): string {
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

export function matchRouteRule(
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

export function routeRuleMatches(pattern: string, pathname: string): boolean {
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

export function routeRuleScore(pattern: string): number {
  return (
    pattern.replace(/\*/g, "").length * 10 - (pattern.match(/\*/g)?.length ?? 0)
  );
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Every page and API response starts as no-store. A route rule that declares a cache (or a cache-control header)
// sets that header before this runs, so an app that asks for caching keeps it.
export function applyDefaultNoStore(response: ServerResponse): void {
  if (!response.hasHeader("cache-control")) {
    response.setHeader("cache-control", "no-store");
  }
}

export function applyRouteRuleHeaders(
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

export function routeRuleCacheControl(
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

export function applyCorsRule(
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

export function serveRouteRuleRedirect(
  response: ServerResponse,
  redirect: RouteRule["redirect"],
): void {
  const normalized = normalizeRouteRuleRedirect(redirect);
  response.writeHead(normalized.statusCode, { location: normalized.to });
  response.end();
}

export function normalizeRouteRuleRedirect(redirect: RouteRule["redirect"]): {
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

export async function serveServerHandler(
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

export async function readRawRequestBody(request: IncomingMessage): Promise<string> {
  const decoder = new TextDecoder("utf-8");
  let raw = "";
  for await (const chunk of request) {
    raw += typeof chunk === "string" ? chunk : decoder.decode(chunk as Uint8Array, { stream: true });
  }
  raw += decoder.decode();
  return raw;
}

export function extractScannableResultBody(result: unknown): { kind: "json" | "text"; body: string } | null {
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

export async function refuseBlockedServerResult(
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

export function serveHalalRefusedResponse(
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

export function createServerEvent(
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

export const RESPONSE_STATUS_SET = Symbol.for("resux.responseStatusSet");

export async function sendServerResult(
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

export function isServerRedirectResult(
  value: unknown,
): value is { type: "redirect"; to: string; statusCode?: number } {
  return Boolean(
    value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "redirect" &&
    typeof (value as { to?: unknown }).to === "string",
  );
}

export function isServerAbortResult(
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
export const PRECOMPRESSED_ENCODINGS = [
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

export async function servePublicFile(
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
  // `resux build` writes the files a deployment serves and the project did not author - sitemap.xml, robots.txt,
  // llms.txt, llms-full.txt - into .output/public. A preview or local server that searched only public/ answered 404
  // for every one of them while the deployment answered 200, which is the one place a person looks before deploying.
  // It is a fallback root rather than a replacement: public/ is searched first, so a project that writes its own copy
  // keeps it, and the framework's own trees are never served from here.
  if (!pathname.startsWith("/__resux/") && !pathname.startsWith("/.resux/")) {
    const outputPublicRoot = path.resolve(appRoot, ".output", "public");
    candidates.push({ base: outputPublicRoot, boundary: outputPublicRoot });
  }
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

export function mimeType(file: string): string {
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

/**
 * Take the tree as it is now as built: nothing is dirty, and the baseline every later call compares against is the
 * current state of the files.
 *
 * The dev server builds once before it listens, and then writes generated directories, placeholders and nitro files at
 * the app root. Those writes land above the baseline the first `ensureDevBuild` call would take on its own, so the call
 * that follows startup - the first request - read them as a save and compiled the app a second time with nothing
 * edited. Marking the tree built once those writes are done is what makes the first request a request.
 */
export function markDevBuildClean(appRoot: string, outDir: string): void {
  devState.lastBuildSourceMtime = latestSourceMtime(appRoot, outDir);
  devState.lastRootEntries = rootEntrySignature(appRoot, outDir);
  devState.dirty = false;
}

/**
 * Diagnostic only: the source paths whose mtime is above a threshold, newest first, as `path@mtime`.
 *
 * Used by the dev dirty log, which has to name what moved rather than only that something did: "source-mtime" alone
 * says a file was newer than the baseline and nothing about which one.
 */
export function devSourcePathsAbove(root: string, outDir: string, threshold: number, limit = 5): string[] {
  const rootPath = path.resolve(root);
  const found: Array<{ relative: string; mtime: number }> = [];
  const visit = (current: string): void => {
    if (shouldSkipDevWatch(current, root, outDir) && path.resolve(current) !== rootPath) {
      return;
    }
    let stats;
    try {
      stats = statSync(current);
    } catch {
      return;
    }
    if (path.resolve(current) !== rootPath && stats.mtimeMs > threshold) {
      found.push({ relative: path.relative(rootPath, current), mtime: stats.mtimeMs });
    }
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
  visit(rootPath);
  return found
    .sort((left, right) => right.mtime - left.mtime)
    .slice(0, limit)
    .map((entry) => `${entry.relative}@${Math.round(entry.mtime)}`);
}

/**
 * Resolves when no dev build is in flight.
 *
 * The dev watcher needs it to decide whether an event is a save: the record of what a build consumed is written when
 * that build finishes, so an event that arrives while a build is running cannot be judged until the build is done. A
 * build that fails is not waited on forever - the failure is the caller's to report, and the loop here only asks
 * whether one is still running.
 */
export async function whenDevBuildIdle(): Promise<void> {
  while (devState.activeBuild) {
    await devState.activeBuild.catch(() => {});
  }
}

export async function ensureDevBuild(
  appRoot: string,
  outDir: string,
  buildOptions: BuildOptions,
  vite?: ViteDevServer,
): Promise<boolean> {
  const startedAtRevision = devState.revision;
  // Kept before the assignment below: the log has to be able to say what the baseline was, not what it became.
  const previousBaseline = devState.lastBuildSourceMtime;
  const sourceMtime = latestSourceMtime(appRoot, outDir);
  // The entry set as well as the mtime: a deletion at the root cannot raise a maximum, so the set is what notices it.
  const rootEntries = rootEntrySignature(appRoot, outDir);
  const dirtyOnEntry = devState.dirty;
  const newerSource = sourceMtime > previousBaseline;
  const changedEntries = rootEntries !== devState.lastRootEntries;
  if (newerSource || changedEntries) {
    devState.lastBuildSourceMtime = sourceMtime;
    devState.lastRootEntries = rootEntries;
    devState.dirty = true;
  }

  let builtThisCall = false;
  while (devState.dirty || devState.activeBuild) {
    if (!devState.activeBuild) {
      builtThisCall = true;
      devState.dirty = false;
      if (logsDevDirty()) {
        const reason = dirtyOnEntry
          ? "flag"
          : newerSource
            ? "source-mtime"
            : changedEntries
              ? "root-entries"
              : "build-in-flight";
        const newerPaths = newerSource
          ? devSourcePathsAbove(appRoot, outDir, previousBaseline)
          : [];
        console.log(
          describeDevBuildStart(
            reason,
            `baseline=${Math.round(previousBaseline)} sourceMtime=${Math.round(sourceMtime)} newer=${newerPaths.length > 0 ? newerPaths.join(",") : "none"}`,
          ),
        );
      }
      // A rebuild prints one completion line, not a start line: an editor that saves on change rebuilds every few
      // seconds while someone types, and a pair each time turns the terminal into a scroll. A rebuild that never
      // completes prints no completion line at all, which is the signal that matters.
      //
      // One consequence worth knowing: syncDevContributedVitePlugins runs after a successful build inside this `then`,
      // so if it throws, the success line has already printed and the catch below prints a failure line for the same
      // compile. Two lines for one compile, the first of them true - expected, not a bug.
      const compileStartedAt = Date.now();
      devState.activeBuild = runCompilerBuild(appRoot, outDir, {
        ...buildOptions,
        vite: "dev",
      })
        .then(async (buildResult) => {
          console.log(describeCompileEnd({ durationMs: Date.now() - compileStartedAt }));
          devState.revision++;
          vite?.moduleGraph.invalidateAll();
          await syncDevContributedVitePlugins(vite, buildResult);
        })
        .catch((error: unknown) => {
          // The compile error still reaches the caller, which is what serves the message to the browser; the line is
          // the record of how long it took to arrive.
          console.error(describeCompileEnd({ durationMs: Date.now() - compileStartedAt, error }));
          throw error;
        })
        .finally(() => {
          devState.activeBuild = null;
        });
    }

    await devState.activeBuild;
  }

  // A build's own output is not an edit: taking the baseline after the build is what stops the next caller from reading
  // the build's work as a save. This is defence in depth and it is not anchored by a test - the watch predicate names
  // every generated tree the build writes, so nothing in the fixtures trips it. What it protects is the next caller
  // from a build that writes somewhere that predicate does not name, which is a case nobody has produced yet. An edit
  // that lands while the build is running does not depend on it: that edit's watcher event is queued before this point
  // and asks for a build of its own.
  if (builtThisCall) {
    devState.lastBuildSourceMtime = latestSourceMtime(appRoot, outDir);
    devState.lastRootEntries = rootEntrySignature(appRoot, outDir);
  }

  // Nothing is dirty and nothing is building, and this call finished a build: that is the drained point. A call that
  // found nothing to build says nothing - a request is not a build, and a line per request would be noise for anyone
  // who turns the variable on. The startup compile prints its own, from the CLI, so a dev server announces that it is
  // idle once at startup and then once per rebuild. Off unless asked for.
  if (builtThisCall && logsDevIdle()) {
    // Deferred by one turn so the caller's own `then` - which sends the reload frame - runs first. A client that waits
    // for this line and then counts frames must never be able to see the line before the frame it is owed, and the
    // line still describes the same drained point.
    setImmediate(() => {
      console.log(describeDevIdle());
    });
  }

  return devState.revision !== startedAtRevision;
}

export function mergeContributedVitePlugins(existingPlugins: any[], contributedPlugins: any[]): any[] {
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

export async function syncDevContributedVitePlugins(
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

export function serveDevEvents(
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

export async function serveViteResuxAsset(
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

export async function serveViteMiddleware(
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
export const RESUX_ASSET_PREFIX_DIRS = ["plugins", "middleware", "handlers", "vue-islands", "chunks", "assets"] as const;

export function resolveResuxViteAssetUrl(pathname: string): string | null {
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

export function isViteInternalRequest(pathname: string): boolean {
  return (
    pathname === "/runtime-client.mjs" ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/node_modules/.vite/") ||
    pathname.startsWith("/assets/_fonts/") ||
    pathname.includes("/_fonts/")
  );
}

/**
 * The entry's path as the platform resolves it, before it becomes a module URL.
 *
 * One file has more than one spelling and a module registry keys by URL, so the entry has to be imported under the one
 * the platform resolves it to. The bundle's own chunks import the entry by a relative path, which resolves from the
 * entry's URL to whatever spelling the platform gives it - on macOS a root under `/var` is `/private/var`, and on
 * Windows a short name is the long one. Imported under the other spelling, the entry is a second module record: the
 * page renders against the first and every island against the second, so a project module with module-level state is
 * evaluated twice and the island's markup disagrees with what the browser hydrates. Measured on a symlinked root: page
 * 1, island 2, and the module's own `import.meta.url` listed both spellings; 1 and one spelling after this.
 */
function resolvedPath(value: string): string {
  // A path that realpath cannot resolve - an unlink or a rename event's target - comes back in the spelling it arrived
  // in. That is deliberate: the failure direction is safe, because a key built from it misses the snapshot entry and a
  // miss means rebuild, which is what a deleted file should cause.
  let resolved = value;
  try {
    // The JavaScript realpath, matching the resolution the bundle's own ids went through: on Windows the native call
    // expands an 8.3 short name to the long one, which is a spelling no id in the graph carries, and it can return an
    // extended-length `\\?\` form that is not a path a module URL can be built from.
    resolved = realpathSync(value);
  } catch {
    return value;
  }
  return resolved.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}

export async function importManifest(outDir: string, dev = false): Promise<LoadedManifest> {
  const file = resolvedPath(
    !dev && (await exists(path.join(outDir, "server-bundle", "index.mjs")))
      ? path.join(outDir, "server-bundle", "index.mjs")
      : path.join(outDir, "server", "manifest.mjs"),
  );
  const stats = await stat(file);
  // The revision query is for the dev server, which loads a rebuilt manifest while it runs. A production server imports
  // its bundle once per process, and there the query costs a module record: the bundled server's own chunks import the
  // entry by its plain path, so `index.mjs?t=<mtime>` and `index.mjs` are two module URLs and a document's module map
  // answers each with its own evaluation. The page rendered from the first and every island from the second, which is
  // two evaluations of any module with module-level state that both reach - visible as a hydration mismatch, because
  // the browser has one. Measured: page 1, islands 2, before this line stopped appending the query outside dev.
  const revision = dev ? `?t=${stats.mtimeMs}` : "";
  return import(`${pathToFileURL(file).href}${revision}`) as Promise<LoadedManifest>;
}

export function readQuery(url: URL): Record<string, string | string[]> {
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

export async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}
