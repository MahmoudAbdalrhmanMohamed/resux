import { createHash } from "node:crypto";
import { importedServerModuleKey } from "./importedModuleKey.js";
import { AUTO_IMPORTED_GLOBAL_NAMES, BUILTIN_AUTO_IMPORTS, RUNTIME_AUTO_IMPORT_NAMES } from "../auto-imports.js";
import { resuxDocsUrl } from "../docs-links.js";
import { bundleConfiguredCollectionIcons } from "../icons/collection-bundle.js";

import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, readFileSync, realpathSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { describeInstalledPath, resolveInstalledPackage, resolveInstalledPackageFrom } from "../installed-package.js";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { NodeTypes, parse as parseTemplate, type AttributeNode, type DirectiveNode, type ElementNode, type Node as VueCompilerNode, type SimpleExpressionNode, type TemplateChildNode } from "@vue/compiler-dom";
import { compileStyle, parse as parseSfc, type SFCStyleBlock } from "@vue/compiler-sfc";
import vuePlugin from "@vitejs/plugin-vue";
import ts from "typescript";
import { describeIslandBrowserGlobalReads } from "./islandBrowserGlobals.js";
import { VUE_SERVER_RENDERER_ENTRY, resetVueRuntimeFallbackWarning, vueRuntimeEntry } from "./vueRuntimeEntry.js";
import { normalizeSnapshotEntries, type SnapshotEntry } from "../runtime/snapshot.js";
import {
  getBuiltinStyleCspHash,
  getResumeBootstrapCspHashes,
  getResumeBootstrapCspVariants,
  getVideoStyleCspHash,
  type ResumeBootstrapCspVariant,
} from "../runtime/resume-csp.js";
import { collectH3ExportNames, warnUnsupportedHelperGlobals } from "./serverHelperDiagnostics.js";
import { build as viteBuild, type Plugin } from "vite";
import { collectEmittedAssetNames, findUnhashedClientAssets } from "./hashed-assets.js";
import { createResux } from "../core/resux.js";
import { readOneOf, warnOnUnknownConfigKeys } from "../core/config.js";
import { cspDirectiveSources } from "../head/utils.js";
import type { ResuxHooks } from "../core/hooks.js";
import { ResuxModuleContainer, type ResuxModuleContext as CoreResuxModuleContext, type ResuxModuleContributions } from "../core/module-container.js";
import { buildLocalePath, normalizeI18nRuntimeConfig, type ResuxI18nRuntimeConfig } from "../i18n/shared.js";
import { withResuxKitContext } from "../kit/index.js";
import { loadProjectPolicy } from "../halal-core/config.js";
import { writeUnscannedMarker } from "../halal-core/report/unscannedMarker.js";
// Build-time icon inlining reads custom collections from disk and installed offline collections, so the Node loaders
// have to be registered in the compiler's own process as well as in the server runtime.
import { registerNodeIconSources } from "../icons/node-sources.js";
import { DEFAULT_CUSTOM_COLLECTIONS_DIR, isIconComponentTag } from "../icons/constants.js";
import { trimSupportFileSuffixes } from "../core/text.js";
import { resolveIconSync } from "../icons/resolver.js";
import type { ResuxIconsConfig } from "../icons/types.js";
import { isPathWithinBoundary } from "../security/path-boundary.js";
import { halalInlinedModuleGuard } from "./halalInlinedModuleGuard.js";
import { isHalalScannedJsonFile } from "../halal-core/scanner/scanContent.js";
import { readAppSourceIdentifiers } from "../halal-core/scanner/scanBuiltOutput.js";
import {
  getClientRuntimeMediaSource,
  getClientRuntimeSource,
  type ComponentStyle,
  type ElementTemplateNode,
  type PageMeta,
  type SlotDefinition,
  type SlotProvider,
  RESUX_PACKAGE_MODES,
  type ResuxPackageMode,
  type ResuxPackagesConfig,
  type TemplateAttribute,
  type TemplateEvent,
  type TemplateNode,
} from "../runtime/index.js";

registerNodeIconSources();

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

export interface CompileErrorLocation {
  file: string;
  line: number;
  column: number;
}

export class ResuxCompileError extends Error {
  readonly location?: CompileErrorLocation;

  constructor(message: string, location?: CompileErrorLocation) {
    super(location ? `${message} (${location.file}:${location.line}:${location.column})` : message);
    this.name = "ResuxCompileError";
    this.location = location;
  }
}

export interface CompiledComponent {
  id: string;
  name: string;
  file: string;
  serverSource: string;
  clientSource: string;
  template: TemplateNode[];
  templateRefs?: string[];
  templateForRefs?: string[];
  handlers: string[];
  styles: ComponentStyle[];
  styleScopeId?: string;
  meta?: PageMeta;
  expressions?: { id: string; original: string; transformed: string; locals: string[]; foldedRawText?: boolean }[];
}

export interface RouteManifestRecord {
  id: string;
  path: string;
  file: string;
  params: string[];
  componentId: string;
  meta?: PageMeta;
}

export interface CompiledPlugin {
  id: string;
  file: string;
  mode: "all" | "server" | "client";
  serverSource: string;
  clientSource: string;
}

export interface ClientEnhancementManifestEntry {
  name: string;
  id: string;
  file: string;
  src: string;
}

export interface CompiledMiddleware {
  id: string;
  name: string;
  file: string;
  mode: "all" | "server" | "client";
  global: boolean;
  serverSource: string;
  clientSource: string;
}

export interface CompiledServerMiddleware {
  id: string;
  file: string;
  source: string;
}

export interface ServerHandlerRecord {
  id: string;
  path: string;
  /** Upper-case HTTP method when the file name carries a method suffix (`hello.get.ts`); undefined matches every method. */
  method?: string;
  file: string;
  params: string[];
  source: string;
}

export interface VueIslandRecord {
  name: string;
  file: string;
}

export interface RouteRuleConfig {
  headers?: Record<string, string>;
  redirect?: string | { to: string; statusCode?: number };
  statusCode?: number;
  cache?: false | string | { maxAge?: number; swr?: number };
  cors?: boolean | {
    origin?: string;
    methods?: string[];
    headers?: string[];
    credentials?: boolean;
  };
  /** Scan incoming request bodies with the halal rules before the handler runs. Off unless opted in. */
  halalScanBody?: boolean;
}

export interface BuildResult {
  appRoot: string;
  outDir: string;
  routes: RouteManifestRecord[];
  components: CompiledComponent[];
  layouts: CompiledComponent[];
  plugins: CompiledPlugin[];
  clientEnhancements: ClientEnhancementManifestEntry[];
  middleware: CompiledMiddleware[];
  serverMiddleware: CompiledServerMiddleware[];
  serverHandlers: ServerHandlerRecord[];
  vueIslands: VueIslandRecord[];
  routeRules: Record<string, RouteRuleConfig>;
  contributions?: ResuxModuleContributions;
  app?: CompiledComponent;
  error?: CompiledComponent;
}

export interface BuildOptions {
  vite?: "build" | "dev";
  server?: "bundle" | "modules";
  hooks?: ResuxHooks;
  changedPath?: string;
  traceBuild?: boolean;
  /**
   * Set by `resux build` and `resux compile`, which run the Halal report pass and write the report before they
   * compile. Without it, this build is one that scanned nothing, and it records that in the artifact.
   */
  halalReportHandled?: boolean;
}

interface ScriptAnalysis {
  setupBody: string;
  imports: string;
  importDeclarations: (ts.ImportDeclaration | ts.ImportEqualsDeclaration)[];
  bindings: string[];
  handlerNames: Set<string>;
  resumableBindings: Set<string>;
  importedBindings: Set<string>;
  inlineHandlerLocals: Map<string, string[]>;
  templateRefBindings: Set<string>;
  refPropertyBindings: Map<string, readonly string[]>;
  handlers: Map<string, ts.Node>;
  sourceFile: ts.SourceFile;
  pageMeta?: PageMeta;
}

type PackageUsageMode = "all" | "client" | "server";

interface PackageSourceFileInput {
  file: string;
  mode: PackageUsageMode;
}

interface PackageManifestEntry {
  name: string;
  specifiers: string[];
  files: string[];
  modes: PackageUsageMode[];
  dynamic: boolean;
  cssImports: string[];
  missing: boolean;
  declaredMode: ResuxPackageMode;
  warnings: string[];
}

interface ClientRuntimePackageRegistry {
  importers: string[];
  cssByPackage: Record<string, string[]>;
  declared: string[];
  modes: Record<string, string>;
}

interface CompileTemplateState {
  file: string;
  templateRefBindings: Set<string>;
  plainValues: ReadonlySet<string>;
  refPropertyBindings: Map<string, readonly string[]>;
  templateRefs: Set<string>;
  bindingIndex: number;
  inlineHandlerIndex: number;
  handlers: TemplateEvent[];
  inlineHandlers: GeneratedHandler[];
  expressions: { id: string; original: string; transformed: string; locals: string[]; foldedRawText?: boolean }[];
  activeLocals: string[];
  allLocals: Set<string>;
  // Setup locals declared with `let` or `var`. A write to one of those can be a plain assignment; a `const` local can only
  // be written through `.value`, and the generated module rejects an assignment to a const.
  mutableLocals: ReadonlySet<string>;
}

interface GeneratedHandler {
  name: string;
  source: string;
  locals?: string[];
}

interface CompileTemplateNodeOptions {
  ifExpressionOverride?: string;
}

interface ConditionalDirectiveInfo {
  kind: "if" | "else-if" | "else";
  directive: DirectiveNode;
  expression?: string;
}

type ResuxConfig = Record<string, unknown> & {
  app?: { head?: unknown };
  css?: unknown;
  i18n?: unknown;
  packages?: unknown;
  video?: unknown;
  modules?: unknown;
  deploy?: {
    target?: "auto" | "node" | "vercel" | "netlify" | "cloudflare" | "static";
    nitroPreset?: string;
  };
  routeRules?: Record<string, RouteRuleConfig>;
  /**
   * Persisted display values every page shows, such as a cart badge that lives in a layout. Each entry is the same
   * shape a page declares, and a page entry wins over an app entry for the same target.
   */
  snapshot?: unknown;
  runtimeConfig?: Record<string, unknown>;
};

type ResuxModuleContext = CoreResuxModuleContext;

type ResuxModuleSetup = (options: unknown, context: ResuxModuleContext) => unknown | Promise<unknown>;

interface BuiltinResuxModule {
  meta?: { name?: string; configKey?: string };
  defaults?: Record<string, unknown>;
  setup: ResuxModuleSetup;
}

/** @internal */
export const RESUMABLE_HANDLER_ALLOWED_GLOBALS = new Set([
  "Math",
  "Number",
  "String",
  "Boolean",
  "Array",
  "Object",
  "Date",
  "JSON",
  "Intl",
  "Promise",
  "console",
  "undefined",
  "globalThis",
  "window",
  "document",
  "navigator",
  "localStorage",
  "sessionStorage",
  "location",
  "history",
  "alert",
  "performance",
  "fetch",
  "Headers",
  "Request",
  "Response",
  "URL",
  "URLSearchParams",
  "AbortController",
  "setTimeout",
  "clearTimeout",
  "setInterval",
  "clearInterval",
  "queueMicrotask",
  "ref",
  "reactive",
  "computed",
  "watch",
  "watchEffect",
  "readonly",
  "toRef",
  "toRefs",
  "unref",
  "isRef",
  "isReactive",
  "isReadonly",
  "nextTick",
  "useState",
  "useGlobalState",
  "useAsyncData",
  "useRoute",
  "useRouter",
  "useHead",
  "useSeoMeta",
  "useRuntimeConfig",
  "useResuxApp",
  "useResuxImage",
  "useI18n",
  "useViewTransition",
  "useAeo",
  "useLocalePath",
  "useSwitchLocalePath",
  "useDevice",
  "$device",
  "apiURL",
  "useFetch",
  "useRequestHeaders",
  "$fetch",
  "useError",
  "clearError",
  "showError",
  "createError",
  "useLazyPackage",
  "useClientPackage",
  "usePackageReady",
  "defineLazyPackage",
  "defineClientOnlyPackage",
  "definePackageAdapter",
  "defineClientEnhancement",
  "useClientEnhancement",
  "onMounted",
  "definePageMeta",
  "defineProps"
]);


const SUPPORT_CLIENT_RUNTIME_HELPERS = [
  "useLazyPackage",
  "useClientPackage",
  "usePackageReady",
  "defineLazyPackage",
  "defineClientOnlyPackage",
  "definePackageAdapter",
  "defineClientEnhancement",
  "useClientEnhancement",
] as const;

// Names the generated component setup destructures from the runtime context. A project auto-import that collides with
// one of these keeps the runtime name: the built-in wins and the project export must be imported explicitly.
/** Runtime helpers the compiler writes into a template expression itself. A template read of one is never a scope lookup. */
const COMPILER_INJECTED_HELPERS = new Set<string>(["unref"]);

const COMPONENT_SETUP_GLOBALS = AUTO_IMPORTED_GLOBAL_NAMES;

const CLIENT_ENHANCEMENT_DIR_CANDIDATES = [
  "client-enhancements",
  "enhancements",
  path.join("app", "client-enhancements"),
  path.join("app", "enhancements"),
] as const;

interface SupportModuleTranspileOptions {
  prefix?: string;
  autoImports?: Array<{ from: string; names: readonly string[] }>;
  rewriteImports?: Record<string, string>;
  /** Compile project files this module imports by relative path or "@/" and "~/" into the build output. */
  userImports?: { outDir: string; supportDir: string; cacheBust?: string };
  /** server/utils exports a server file may use without importing them. */
  serverUtils?: ServerUtilExports[];
  /**
   * Refuse the specifiers Vite resolves for the browser (`?raw`, `?inline`, `?worker`) in this module.
   *
   * The production server bundle refuses them through serverAssetQueryGuard, a bundler plugin that never runs in dev:
   * in dev the server modules go through this function instead, so the same rule has to be applied here or `resux dev`
   * accepts a module the build refuses. Only the server-side call sites set this; a client module compiles as before.
   */
  rejectsUnsupportedAssetQueries?: boolean;
}

interface ServerUtilExports {
  file: string;
  names: string[];
}

export async function buildProject(appRoot: string, outDir = path.join(appRoot, ".resux"), options: BuildOptions = {}): Promise<BuildResult> {
  resetVueRuntimeFallbackWarning();
  resetImageTransformCollector();
  const absoluteRoot = path.resolve(appRoot);
  const absoluteOut = path.resolve(outDir);
  const buildOptions = {
    vite: options.vite ?? "build",
    server: options.server ?? (options.vite === "dev" ? "modules" : "bundle"),
    hooks: options.hooks,
    traceBuild: options.traceBuild === true,
    halalReportHandled: options.halalReportHandled === true
  };
  const mode = buildOptions.vite === "dev" ? "dev" : "build";
  const incrementalDevBuild = mode === "dev" && typeof options.changedPath === "string" && options.changedPath.length > 0;
  const hooks = buildOptions.hooks ?? createResux({ rootDir: absoluteRoot, buildDir: absoluteOut, config: {} }).hooks;

  try {
    if (!incrementalDevBuild) {
      await cleanGeneratedOutput(absoluteOut);
    }
    await ensureGeneratedDirs(absoluteOut, buildOptions.vite === "dev");

    const { config: runtimeConfig, moduleContainer } = await readRuntimeConfig(absoluteRoot, absoluteOut, hooks);
    // The app's own origin, decided once at build time and carried in the manifest: the server has no other way to know
    // it, which is why the media path used to take it from a request header.
    const siteOrigin = normalizeSiteOrigin(runtimeConfig.siteUrl);
    const contributions = moduleContainer.contributions;
    // After readRuntimeConfig, because that is where resux.config.* and its modules are loaded: a module's
    // build:before handler registered earlier than this never ran. The cost of the move is that the output
    // directory has already been cleaned and the config module compiled to <outDir>/server/config.mjs by the
    // time the hook fires, so a module inspecting an empty output directory sees a different world than the
    // reference implies. A module refusing a build still works.
    await hooks.callHook("build:before", { appRoot: absoluteRoot, outDir: absoluteOut, mode });
    await hooks.callHook("config:resolved", { rootDir: absoluteRoot, buildDir: absoluteOut, config: runtimeConfig });
    const compileIcons = readCompileIconsConfig(runtimeConfig, absoluteRoot);
    if (compileIcons) {
      // A collection the config names has to render, so the icons it covers are resolved and registered before any
      // template compiles: the per-template resolution below is synchronous and cannot fetch.
      await bundleConfiguredCollectionIcons(absoluteRoot, compileIcons);
    }
    setCompileIconsConfig(compileIcons);
    await hooks.callHook("app:resolve", { appRoot: absoluteRoot, outDir: absoluteOut });

    const routeRules = createRouteRules(runtimeConfig);
    const componentDirs = unique([
      path.join(absoluteRoot, "components"),
      path.join(absoluteRoot, "app", "components"),
      ...contributions.componentDirs.map((entry) => path.resolve(absoluteRoot, entry.path))
    ]);
    await hooks.callHook("components:dirs", { dirs: componentDirs });
    const componentFiles = await discoverVueFilesFromDirs(componentDirs);
    componentFiles.push(...contributions.components.map((entry) => path.resolve(absoluteRoot, entry.file)));
    const uniqueComponentFiles = unique(componentFiles).sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));

    const pageFiles = await discoverAppVueFiles(absoluteRoot, "pages");
    const layoutFiles = await discoverAppVueFiles(absoluteRoot, "layouts");
    const appFile = await optionalFile(path.join(absoluteRoot, "app.vue"))
      ?? await optionalFile(path.join(absoluteRoot, "app", "app.vue"));
    const errorFile = await optionalFile(path.join(absoluteRoot, "error.vue"))
      ?? await optionalFile(path.join(absoluteRoot, "app", "error.vue"));

    const pluginDirs = [
      path.join(absoluteRoot, "plugins"),
      path.join(absoluteRoot, "app", "plugins"),
      path.join(absoluteRoot, "enhancements"),
      path.join(absoluteRoot, "client-enhancements"),
      path.join(absoluteRoot, "app", "enhancements"),
      path.join(absoluteRoot, "app", "client-enhancements"),
    ];
    await hooks.callHook("plugins:dirs", { dirs: pluginDirs });
    const pluginFiles = await discoverSupportTsFiles(absoluteRoot, "plugins");
    const modulePluginEntries = contributions.plugins.map((entry) => ({
      file: path.resolve(absoluteRoot, entry.src),
      mode: entry.mode ?? "all"
    }));
    const pluginModeByFile = new Map<string, "all" | "server" | "client">();
    for (const entry of modulePluginEntries) {
      pluginModeByFile.set(entry.file, entry.mode);
      pluginFiles.push(entry.file);
    }
    const clientEnhancementFiles = await discoverClientEnhancementFiles(absoluteRoot);
    // A file dropped into an enhancements directory without the .client suffix is not registered, and the only sign is a
    // failing useClientEnhancement() call at runtime. Say so at build time instead.
    for (const skipped of await discoverSkippedClientEnhancementFiles(absoluteRoot)) {
      const relative = normalizePath(path.relative(absoluteRoot, skipped));
      const baseName = path.basename(skipped).replace(/\.[cm]?[tj]s$/, "");
      console.warn(
        `[resux] Warning: ${relative} sits in an enhancements directory but its name does not end in .client.ts, so it is not registered. Rename it to ${baseName}.client.ts to register it as a client enhancement.`
      );
    }
    for (const file of clientEnhancementFiles) {
      if (!pluginModeByFile.has(file)) {
        pluginModeByFile.set(file, "client");
      }
      pluginFiles.push(file);
    }
    const clientEnhancementFileSet = new Set(
      clientEnhancementFiles.map((file) => normalizePath(path.resolve(file))),
    );

    const middlewareDirs = [path.join(absoluteRoot, "middleware"), path.join(absoluteRoot, "app", "middleware")];
    await hooks.callHook("middleware:dirs", { dirs: middlewareDirs });
    const middlewareFiles = await discoverSupportTsFiles(absoluteRoot, "middleware");
    const moduleMiddlewareEntries = contributions.middleware.map((entry) => ({
      file: path.resolve(absoluteRoot, entry.src),
      mode: entry.mode ?? "all",
      global: entry.global === true,
      name: entry.name
    }));
    const middlewareMetaByFile = new Map<string, { mode: "all" | "server" | "client"; global: boolean; name: string }>();
    for (const entry of moduleMiddlewareEntries) {
      middlewareMetaByFile.set(entry.file, entry);
      middlewareFiles.push(entry.file);
    }

    const serverMiddlewareFiles = await discoverSupportTsFiles(absoluteRoot, path.join("server", "middleware"));
    const serverHandlerFiles: Array<{ file: string; path: string; method?: string }> = [
      ...await discoverServerFiles(path.join(absoluteRoot, "server", "api"), "/api"),
      ...await discoverServerFiles(path.join(absoluteRoot, "server", "routes"), "")
    ];
    for (const handler of contributions.serverHandlers) {
      serverHandlerFiles.push({
        file: path.resolve(absoluteRoot, handler.handler),
        path: normalizeRoutePath(handler.route)
      });
    }

    const vueIslands = await discoverVueIslands(absoluteRoot);
    await warnOnMisplacedIslandFiles(absoluteRoot);
    // Not gated on there being a .vue island: the files this names are the ones that are not .vue islands, and an app
    // whose only island is a .ts file with a template string is exactly the app that never heard about it.
    await failIslandRuntimeTemplates(absoluteRoot);
    const allFiles = [...uniqueComponentFiles, ...layoutFiles, ...pageFiles, ...(appFile ? [appFile] : []), ...(errorFile ? [errorFile] : [])];
    const idByFile = new Map<string, string>();
    const compiledByFile = new Map<string, CompiledComponent>();
    let index = 0;

    for (const file of allFiles) {
      idByFile.set(file, `m${index++}`);
    }

    const componentAutoImportDirs = unique([
      path.join(absoluteRoot, "composables"),
      path.join(absoluteRoot, "utils"),
      path.join(absoluteRoot, "shared"),
      ...contributions.importDirs.map((dir) => path.resolve(absoluteRoot, dir))
    ]);
    const componentAutoImports = await discoverAutoImportsFromDirs(absoluteRoot, componentAutoImportDirs);
    warnAboutRuntimeBuiltinCollisions(componentAutoImports);
    // Every compiled file's module, so a .vue import can name the component the build already produced for it.
    const componentModules = new Map<string, string>(
      [...idByFile].map(([file, id]) => [normalizePath(file), `./${id}.mjs`])
    );
    for (const file of allFiles) {
      const component = await compileVueFile(file, {
        id: idByFile.get(file)!,
        name: inferComponentName(absoluteRoot, file, componentDirs),
        outDir: absoluteOut,
        autoImports: componentAutoImports,
        componentModules,
        islandNames: vueIslands.map((island) => island.name)
      });
      compiledByFile.set(file, component);
      // A package listed in packages.clientOnly must never execute while the server renders, so the server module does
      // not import it: the binding is a stub, and the browser module keeps the real import.
      const clientOnlyPackages = normalizeConfiguredPackageList(readConfiguredPackages(runtimeConfig).clientOnly);
      const stubbedServerSource = stubClientOnlyPackageImports(component.serverSource, clientOnlyPackages);
      if (stubbedServerSource !== component.serverSource) {
        const stubbed = clientOnlyPackages.filter((name) =>
          new RegExp(`from\\s+["']${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:/[^"']*)?["']`).test(component.serverSource));
        console.warn(
          `[resux] Warning: ${path.relative(absoluteRoot, file)} statically imports ${stubbed.map((name) => `"${name}"`).join(", ")}, `
          + `listed in packages.clientOnly. A static import is stubbed on the server and yields no value there. `
          + `Read the package with useClientPackage instead.`,
        );
      }
      component.serverSource = stubbedServerSource;
      await writeFile(path.join(absoluteOut, "server", `${component.id}.mjs`), component.serverSource, "utf8");
      await writeFile(path.join(absoluteOut, "vite-client", "handlers", `${component.id}.mjs`), component.clientSource, "utf8");
    }

    // Components are registered by name, so a page, layout, app or error file named like an auto-discovered
    // component would replace it and render itself without end. Fail the build with both file names instead.
    const componentFileByName = new Map<string, string>();
    for (const file of uniqueComponentFiles) {
      componentFileByName.set(compiledByFile.get(file)!.name, file);
    }
    for (const file of [...layoutFiles, ...pageFiles, ...(appFile ? [appFile] : []), ...(errorFile ? [errorFile] : [])]) {
      const name = compiledByFile.get(file)!.name;
      const componentFile = componentFileByName.get(name);
      if (componentFile && componentFile !== file) {
        throw new ResuxCompileError(
          `${normalizePath(path.relative(absoluteRoot, file))} and the component ${normalizePath(path.relative(absoluteRoot, componentFile))} both resolve to the component name "${name}". Rename one of the files.`,
        );
      }
    }

    const baseRoutes = createRouteManifest(absoluteRoot, pageFiles, idByFile, compiledByFile);
    for (const extender of contributions.pagesExtenders) {
      await extender(baseRoutes as unknown as Array<Record<string, unknown>>);
    }
    await hooks.callHook("pages:extend", { pages: baseRoutes as unknown as Array<Record<string, unknown>> });
    const routes = localizeRouteManifest(baseRoutes, runtimeConfig);
    await hooks.callHook("pages:resolved", { pages: routes as unknown as Array<Record<string, unknown>> });

    // In dev the server modules are imported straight from the build output, so compiled helper imports need a per-build
    // query to be re-evaluated after an edit (the handler import in the manifest already has one).
    const cacheBust = buildOptions.vite === "dev" ? String(Date.now()) : undefined;
    const components = allFiles.map((file) => compiledByFile.get(file)!);
    const layouts = layoutFiles.map((file) => compiledByFile.get(file)!);
    assertKnownLayoutNames(components, new Set(layouts.map((layout) => layoutNameFromFile(layout.file))));
    const plugins = unique(pluginFiles).sort((left, right) => normalizePath(left).localeCompare(normalizePath(right))).map((file, pluginIndex) => {
      if (!clientEnhancementFileSet.has(normalizePath(path.resolve(file)))) {
        assertPluginExportShape(file, absoluteRoot);
      }
      const compiled = compilePluginFile(file, pluginIndex, absoluteOut, cacheBust);
      const mode = pluginModeByFile.get(file);
      if (mode) {
        compiled.mode = mode;
      }
      return compiled;
    });
    const clientEnhancements = plugins
      .filter((plugin) => (
        plugin.mode !== "server"
        && clientEnhancementFileSet.has(normalizePath(path.resolve(plugin.file)))
      ))
      .map((plugin) => ({
        name: supportFileBaseName(plugin.file),
        id: plugin.id,
        file: plugin.file,
        src: `/__resux/plugins/${plugin.id}.mjs`,
      }))
      .sort((left, right) => left.name.localeCompare(right.name) || normalizePath(left.file).localeCompare(normalizePath(right.file)));
    const middleware = unique(middlewareFiles).sort((left, right) => normalizePath(left).localeCompare(normalizePath(right))).map((file, middlewareIndex) => {
      const compiled = compileMiddlewareFile(file, middlewareIndex, absoluteOut, cacheBust);
      const meta = middlewareMetaByFile.get(file);
      if (meta) {
        compiled.mode = meta.mode;
        compiled.global = meta.global;
        compiled.name = kebabCase(meta.name);
      }
      return compiled;
    });
    const serverUtils = await collectServerUtilExports(absoluteRoot);
    const serverMiddleware = serverMiddlewareFiles.map((file, middlewareIndex) => compileServerMiddlewareFile(file, middlewareIndex, absoluteRoot, absoluteOut, cacheBust, serverUtils));
    const serverHandlers = uniqueServerHandlers(serverHandlerFiles).map((record, handlerIndex) => compileServerHandlerFile(record.file, handlerIndex, absoluteRoot, record.path, absoluteOut, cacheBust, record.method, serverUtils));
    warnAboutServerImportsTheBuildCannotFollow(absoluteRoot, [
      ...serverHandlerFiles.map((record) => record.file),
      ...serverMiddlewareFiles,
      // A plugin runs on the server too, and one that imports a name built at run time loses it the same way.
      ...pluginFiles,
    ]);
    const app = appFile ? compiledByFile.get(appFile) : undefined;
    const error = errorFile ? compiledByFile.get(errorFile) : undefined;
    await hooks.callHook("components:extend", { components: components as unknown as Array<Record<string, unknown>> });
    await hooks.callHook("plugins:extend", { plugins: plugins as unknown as Array<Record<string, unknown>> });
    await hooks.callHook("middleware:extend", { middleware: middleware as unknown as Array<Record<string, unknown>> });
    // After the hook, not before it: a module contributes middleware by pushing onto this list, and a check that ran
    // earlier would refuse a name the module had just provided.
    assertKnownRouteMiddleware(components, new Set(middleware.map((entry) => entry.name)));

    for (const plugin of plugins) {
      if (plugin.mode !== "client") {
        await writeFile(path.join(absoluteOut, "server", "resux-plugins", `${plugin.id}.mjs`), plugin.serverSource, "utf8");
      }
      if (plugin.mode !== "server") {
        await writeFile(path.join(absoluteOut, "vite-client", "plugins", `${plugin.id}.mjs`), plugin.clientSource, "utf8");
      }
    }
    await writeClientEnhancementManifests(absoluteOut, clientEnhancements);

    for (const entry of middleware) {
      if (entry.mode !== "client") {
        await writeFile(path.join(absoluteOut, "server", "resux-middleware", `${entry.id}.mjs`), entry.serverSource, "utf8");
      }
      if (entry.mode !== "server") {
        await writeFile(path.join(absoluteOut, "vite-client", "middleware", `${entry.id}.mjs`), entry.clientSource, "utf8");
      }
    }

    for (const entry of serverMiddleware) {
      await writeFile(path.join(absoluteOut, "server", "request-middleware", `${entry.id}.mjs`), entry.source, "utf8");
    }

    for (const handler of serverHandlers) {
      await writeFile(path.join(absoluteOut, "server", "handlers", `${handler.id}.mjs`), handler.source, "utf8");
    }

    for (const island of vueIslands) {
      const islandEntryDir = path.join(absoluteOut, "vite-client", "vue-islands");
      await writeFile(path.join(islandEntryDir, `${island.name}.mjs`), createVueIslandClientSource(island, islandEntryDir), "utf8");
    }

    // The server half of each island exists only in a bundled server build: the manifest of any other build is
    // imported by Node as it is, and Node cannot import a .vue file.
    //
    // `islands.server: "client-only"` is a rendering decision, so it is read here, where the decision is made, and not
    // only in the failure path it used to guard: an app that says its islands are client-only gets no island renderer,
    // whether or not one could have been compiled. A build that compiled renderers and then declined to use them would
    // be the setting not doing what its name says.
    const islandsClientOnly = readIslandsServerMode(runtimeConfig) === "client-only";
    const serverRendersIslands = buildOptions.server === "bundle" && buildOptions.vite !== "dev" && !islandsClientOnly;
    if (islandsClientOnly && vueIslands.length > 0) {
      const names = vueIslands.map((island) => island.name).join(", ");
      console.warn(
        `[resux] islands.server is "client-only": no island is rendered on the server, so every island in this app `
        + `(${names}) is served as an empty container and mounted in the browser. This build writes no island renderer `
        + "and no island server bundle; a deploy of it warns once instead of refusing the artifact.",
      );
    }
    if (serverRendersIslands && vueIslands.length > 0) {
      const islandServerDir = path.join(absoluteOut, "server", "vue-islands");
      await mkdir(islandServerDir, { recursive: true });
      for (const island of vueIslands) {
        await writeFile(path.join(islandServerDir, `${island.name}.mjs`), createVueIslandServerSource(island, islandServerDir), "utf8");
        const globalsWarning = describeIslandBrowserGlobalReads(island.name, island.file, await readFile(island.file, "utf8"));
        if (globalsWarning) console.warn(globalsWarning);
      }
    }

    const importDirs = unique([
      path.join(absoluteRoot, "composables"),
      path.join(absoluteRoot, "utils"),
      path.join(absoluteRoot, "shared"),
      path.join(absoluteRoot, "server", "utils"),
      ...contributions.importDirs.map((dir) => path.resolve(absoluteRoot, dir))
    ]);
    await hooks.callHook("imports:dirs", { dirs: importDirs });
    const discoveredAutoImports = await discoverAutoImportsFromDirs(absoluteRoot, importDirs);
    const mergedImports = dedupeImports([...contributions.imports, ...discoveredAutoImports]);
    await hooks.callHook("imports:extend", { imports: mergedImports as unknown as Array<Record<string, unknown>> });
    await hooks.callHook("app:templates", { outDir: absoluteOut, templatesDir: path.join(absoluteOut, "templates") });
    const generatedTemplateFiles = await writeModuleTemplates(absoluteOut, contributions);
    await hooks.callHook("app:templatesGenerated", { outDir: absoluteOut, files: generatedTemplateFiles });

    const additionalSharedPackageFiles = unique([
      ...await discoverSupportTsFiles(absoluteRoot, "composables"),
      ...await discoverSupportTsFiles(absoluteRoot, "utils"),
      ...await discoverSupportTsFiles(absoluteRoot, "shared"),
    ]);
    const additionalServerPackageFiles = unique([
      ...await discoverSupportTsFiles(absoluteRoot, path.join("server", "utils")),
      ...await discoverSupportTsFiles(absoluteRoot, path.join("server", "plugins")),
    ]);
    const packageSources: PackageSourceFileInput[] = uniquePackageSourceFiles([
      ...components.map((component) => ({ file: component.file, mode: "all" as const })),
      ...plugins.map((plugin) => ({ file: plugin.file, mode: plugin.mode as PackageUsageMode })),
      ...middleware.map((entry) => ({ file: entry.file, mode: entry.mode as PackageUsageMode })),
      ...serverMiddleware.map((entry) => ({ file: entry.file, mode: "server" as const })),
      ...serverHandlers.map((entry) => ({ file: entry.file, mode: "server" as const })),
      ...additionalSharedPackageFiles.map((file) => ({ file, mode: "all" as const })),
      ...additionalServerPackageFiles.map((file) => ({ file, mode: "server" as const })),
    ]);
    const packageDiagnostics = await analyzePackageUsage(
      absoluteRoot,
      packageSources,
      runtimeConfig,
    );
    const packageRegistry = createClientRuntimePackageRegistry(
      absoluteRoot,
      readConfiguredPackages(runtimeConfig),
      packageDiagnostics,
    );
    const clientEnhancementPackages = await resolveClientEnhancementPackages(clientEnhancements, packageRegistry);
    const buildCompatibilityId = createBuildCompatibilityId({
      runtimeConfig,
      routes,
      components,
      plugins,
      middleware,
      serverMiddleware,
      serverHandlers,
      packages: packageDiagnostics,
    });
    injectRuntimeBuildCompatibilityId(runtimeConfig, buildCompatibilityId);

    let runtimeClientSrc: string | undefined;
    let entrySrc: Record<string, string> | undefined;
    let islandCss: Record<string, string[]> | undefined;
    // Empty for a dev build, which compiles no client assets and so runs no extender: the island server build then
    // resolves the framework's three, exactly as it did before this was plumbed through.
    let appResolveAliases: Array<{ find: string | RegExp; replacement: string }> = [];
    if (buildOptions.vite === "dev") {
      await writeViteClientRuntime(absoluteOut, packageRegistry, true);
      await hooks.callHook("vite:compiled", { outDir: absoluteOut, dev: true });
    } else {
      const clientAssets = await buildClientAssets(
        absoluteRoot,
        absoluteOut,
        components,
        plugins,
        middleware,
        vueIslands,
        packageRegistry,
        hooks,
        contributions,
      );
      runtimeClientSrc = clientAssets.runtimeClientSrc;
      entrySrc = clientAssets.entrySrc;
      islandCss = clientAssets.islandCss;
      appResolveAliases = clientAssets.appResolveAliases;
      await writeClientEnhancementManifests(absoluteOut, clientEnhancements, entrySrc, clientEnhancementPackages);
      await hooks.callHook("vite:compiled", { outDir: absoluteOut, dev: false });
    }
    await ensureServerComponentModules(absoluteOut, components);

    const runtimeArtifacts = buildRuntimeArtifacts({
      routes,
      components,
      layouts,
      plugins,
      clientEnhancements,
      middleware,
      serverMiddleware,
      serverHandlers,
      vueIslands,
      app,
      error,
      runtimeConfig,
      routeRules,
      packages: packageDiagnostics,
      buildOptions: { vite: buildOptions.vite, server: buildOptions.server },
      imageTransforms: imageTransformCollector.transforms,
      imageTransformsUnread: {
        dynamicTags: imageTransformCollector.dynamicTags,
        computedOptions: countComputedImageOptions([...components, ...layouts, app, error]),
      },
      contributions: {
        ...contributions,
        imports: mergedImports
      }
    });

    await hooks.callHook("build:manifest", { manifest: runtimeArtifacts.manifest as Record<string, unknown>, outDir: absoluteOut });
    const writeServerManifest = (serverIslands: VueIslandRecord[]) => writeFile(
      path.join(absoluteOut, "server", "manifest.mjs"),
      createServerManifestSource(routes, components, layouts, plugins, middleware, serverMiddleware, serverHandlers, serverIslands, vueIslands, app, error, runtimeConfig, buildOptions, absoluteRoot, runtimeClientSrc, entrySrc, islandCss, siteOrigin, appUsesImagePipeline(absoluteRoot)),
      "utf8"
    );
    await writeServerManifest(serverRendersIslands ? vueIslands : []);
    await writeGeneratedArtifacts(absoluteOut, runtimeArtifacts, buildOptions.vite === "dev", absoluteRoot);
    await hooks.callHook("prepare:types", {
      outDir: absoluteOut,
      files: [
        path.join(absoluteOut, "resux.d.ts"),
        path.join(absoluteOut, "imports.d.ts"),
        path.join(absoluteOut, "components.d.ts"),
        path.join(absoluteOut, "server-routes.d.ts")
      ]
    });

    if (buildOptions.server === "bundle") {
      try {
        await buildServerBundle(absoluteRoot, absoluteOut, vueIslands.length > 0 && serverRendersIslands, appResolveAliases);
      } catch (error) {
        // Islands are a progressive enhancement, but shipping a page whose island is silently gone is a substitution
        // nobody asked for, so a build that cannot compile them for the server stops and names them. There is no
        // fallback here: an app that wants browser-only islands says so up front, with islands.server: "client-only",
        // and then this build never writes an island renderer to fail at (see above). A build that got this far asked
        // for server-rendered islands, so a failure to produce them is a failure.
        if (!serverRendersIslands) throw error;
        if ((error as { resuxUnsupportedAssetQuery?: boolean } | null)?.resuxUnsupportedAssetQuery) throw error;
        if (!isIslandServerBuildFailure(error, vueIslands, absoluteOut)) throw error;
        const names = vueIslands.map((island) => island.name).join(", ");
        const detail = error instanceof Error ? error.message : String(error);
        throw new ResuxCompileError(
          `The Vue islands could not be compiled for the server: ${detail} `
          + `Every island in this app (${names}) would be served as an empty container with nothing server rendered, `
          + "so the build stops rather than shipping a page whose island is silently missing. Fix the island build and "
          + 'build again. If this app\'s islands are meant to run only in the browser, say so and the build will not '
          + 'compile them for the server at all: set islands: { server: "client-only" } in resux.config.ts.',
        );
      }
    }

    await hooks.callHook("build:done", { appRoot: absoluteRoot, outDir: absoluteOut, mode });
    // A production artifact this path built without a Halal report records that it was never scanned, so a start
    // or preview can tell that apart from an artifact whose report was removed. `resux build` writes the report
    // before it compiles, so it never gets here; a dev build is not an artifact anyone serves from.
    if (buildOptions.vite !== "dev" && buildOptions.halalReportHandled !== true) {
      // This build scanned nothing, so it owns the record of that fact. A report left by an earlier build in the
      // same directory would be verified against this artifact, and a report's markdown sibling left behind would
      // refuse a legitimately unscanned one, so both go before the record is written. `resux build` and
      // `resux compile` write a fresh report before they compile and set halalReportHandled, so this never removes
      // the report of the build that is running.
      await rm(path.join(absoluteOut, "halal-report.json"), { force: true });
      await rm(path.join(absoluteOut, "halal-report.md"), { force: true });
      writeUnscannedMarker(absoluteOut, `buildProject (${mode})`);
    }
    return {
      appRoot: absoluteRoot,
      outDir: absoluteOut,
      routes,
      components,
      layouts,
      plugins,
      clientEnhancements,
      middleware,
      serverMiddleware,
      serverHandlers,
      vueIslands,
      routeRules,
      contributions,
      app,
      error
    };
  } catch (error) {
    await hooks.callHook("build:error", { appRoot: absoluteRoot, outDir: absoluteOut, mode, error });
    throw error;
  }
}

function createBuildCompatibilityId(input: {
  runtimeConfig: Record<string, unknown>;
  routes: RouteManifestRecord[];
  components: CompiledComponent[];
  plugins: CompiledPlugin[];
  middleware: CompiledMiddleware[];
  serverMiddleware: CompiledServerMiddleware[];
  serverHandlers: ServerHandlerRecord[];
  packages: PackageManifestEntry[];
}): string {
  const hash = createHash("sha256");
  hash.update("resux-build-compatibility-v1\0");
  hash.update(getClientRuntimeSource());
  hash.update(JSON.stringify(input.runtimeConfig));
  hash.update(JSON.stringify(input.routes.map(({ id, path: routePath, params, componentId, meta }) => ({ id, path: routePath, params, componentId, meta }))));
  for (const component of input.components) {
    hash.update(component.id);
    hash.update(component.serverSource);
    hash.update(component.clientSource);
  }
  for (const plugin of input.plugins) {
    hash.update(plugin.id);
    hash.update(plugin.serverSource);
    hash.update(plugin.clientSource);
  }
  for (const entry of input.middleware) {
    hash.update(entry.id);
    hash.update(entry.serverSource);
    hash.update(entry.clientSource);
  }
  for (const entry of input.serverMiddleware) {
    hash.update(entry.id);
    hash.update(entry.source);
  }
  for (const entry of input.serverHandlers) {
    hash.update(entry.id);
    hash.update(entry.method ?? "");
    hash.update(entry.source);
  }
  hash.update(JSON.stringify(input.packages));
  return hash.digest("hex").slice(0, 24);
}

function injectRuntimeBuildCompatibilityId(runtimeConfig: Record<string, unknown>, buildId: string): void {
  const configuredRuntime = isPlainObject(runtimeConfig.runtimeConfig)
    ? runtimeConfig.runtimeConfig
    : {};
  const publicConfig = isPlainObject(configuredRuntime.public)
    ? configuredRuntime.public
    : {};
  configuredRuntime.public = {
    ...publicConfig,
    __resuxBuildId: buildId,
  };
  runtimeConfig.runtimeConfig = configuredRuntime;
}

async function cleanGeneratedOutput(outDir: string): Promise<void> {
  const directoryRmOptions = {
    recursive: true,
    force: true,
    maxRetries: 6,
    retryDelay: 40,
  } as const;
  await mkdir(outDir, { recursive: true });
  await rm(path.join(outDir, "server"), directoryRmOptions);
  await rm(path.join(outDir, "server-bundle"), directoryRmOptions);
  await rm(path.join(outDir, "client"), directoryRmOptions);
  await rm(path.join(outDir, "vite-client"), directoryRmOptions);
  await rm(path.join(outDir, "manifest"), directoryRmOptions);
  await rm(path.join(outDir, "types"), directoryRmOptions);
  await rm(path.join(outDir, "cache"), directoryRmOptions);
  await rm(path.join(outDir, "dev"), directoryRmOptions);
  await rm(path.join(outDir, "templates"), directoryRmOptions);
  await rm(path.join(outDir, "app.mjs"), { force: true });
  await rm(path.join(outDir, "routes.mjs"), { force: true });
  await rm(path.join(outDir, "plugins.mjs"), { force: true });
  await rm(path.join(outDir, "middleware.mjs"), { force: true });
  await rm(path.join(outDir, "components.mjs"), { force: true });
  await rm(path.join(outDir, "imports.mjs"), { force: true });
  await rm(path.join(outDir, "resux.d.ts"), { force: true });
  await rm(path.join(outDir, "imports.d.ts"), { force: true });
  await rm(path.join(outDir, "components.d.ts"), { force: true });
  await rm(path.join(outDir, "server-routes.d.ts"), { force: true });
  await rm(path.join(outDir, "manifest.json"), { force: true });
  await rm(path.join(outDir, "client-enhancements.mjs"), { force: true });
}

async function ensureGeneratedDirs(outDir: string, _dev: boolean): Promise<void> {
  await mkdir(path.join(outDir, "server"), { recursive: true });
  await mkdir(path.join(outDir, "server", "resux-plugins"), { recursive: true });
  await mkdir(path.join(outDir, "server", "resux-middleware"), { recursive: true });
  await mkdir(path.join(outDir, "server", "request-middleware"), { recursive: true });
  await mkdir(path.join(outDir, "server", "handlers"), { recursive: true });
  await mkdir(path.join(outDir, "server", "config-modules"), { recursive: true });
  await mkdir(path.join(outDir, "client", "handlers"), { recursive: true });
  await mkdir(path.join(outDir, "client", "vue-islands"), { recursive: true });
  await mkdir(path.join(outDir, "client", "plugins"), { recursive: true });
  await mkdir(path.join(outDir, "client", "middleware"), { recursive: true });
  await mkdir(path.join(outDir, "vite-client", "handlers"), { recursive: true });
  await mkdir(path.join(outDir, "vite-client", "vue-islands"), { recursive: true });
  await mkdir(path.join(outDir, "vite-client", "plugins"), { recursive: true });
  await mkdir(path.join(outDir, "vite-client", "middleware"), { recursive: true });
  await mkdir(path.join(outDir, "manifest"), { recursive: true });
  await mkdir(path.join(outDir, "types"), { recursive: true });
  await mkdir(path.join(outDir, "cache"), { recursive: true });
  await mkdir(path.join(outDir, "templates"), { recursive: true });
  await mkdir(path.join(outDir, "dev"), { recursive: true });
}

const VITE_ASSET_QUERY = /[?&]url(&|$)/;
const UNSUPPORTED_SERVER_ASSET_QUERY = /[?&](raw|inline|worker|sharedworker)(?:&|$)/;

/**
 * Throws for every import in `source` that names a suffix only the browser bundler resolves. The same sentence
 * serverAssetQueryGuard throws, raised from the module compiler the dev server uses for server files.
 */
function assertNoUnsupportedAssetQueries(file: string, source: string): void {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length > 0
      && ts.isStringLiteral(node.arguments[0]!)
    ) {
      specifiers.push((node.arguments[0] as ts.StringLiteral).text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  for (const specifier of specifiers) {
    const decoded = decodeAssetQuerySpecifier(specifier);
    const match = UNSUPPORTED_SERVER_ASSET_QUERY.exec(decoded);
    if (match) {
      throw unsupportedServerAssetQueryError(decoded, match[1]!, file);
    }
  }
}

function decodeAssetQuerySpecifier(value: string): string {
  return value.includes("%3F") || value.includes("%26")
    ? value.replace(/%3F/gi, "?").replace(/%26/g, "&")
    : value;
}

function unsupportedServerAssetQueryError(specifier: string, suffix: string, importer?: string): Error {
  const origin = importer
    ? ` (imported by ${path.relative(process.cwd(), importer).split(path.sep).join("/")})`
    : "";
  const error = new Error(
    `Resux cannot build ${specifier}${origin} for the server: Vite's \`?${suffix}\` import suffix is resolved by the bundler and does not exist in the server build. `
    + "Move this import into a client-only module (a .client.ts enhancement or a clientOnly package adapter) and read the value in the browser, "
    + "or import the file with `?url` and fetch it at runtime."
  ) as Error & { resuxUnsupportedAssetQuery?: boolean; resuxUnsupportedAssetQuerySpecifier?: string };
  error.resuxUnsupportedAssetQuery = true;
  error.resuxUnsupportedAssetQuerySpecifier = specifier;
  return error;
}

function isClientOnlySource(file: string): boolean {
  return path.basename(file).includes(".client.") || file.split(path.sep).includes("client-enhancements");
}

async function findUnsupportedAssetQueryInProject(root: string, hint?: string): Promise<string | null> {
  const skip = new Set(["node_modules", ".git", ".resux", ".output", "dist", "public", ".nuxt"]);
  const hintBase = hint ? path.basename(hint.split(/[?#]/)[0]!) : null;
  let fallback: string | null = null;
  const queue = [root];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!skip.has(entry.name)) queue.push(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile() || !/\.(?:[cm]?[jt]sx?|vue|css|scss|sass|less|styl|stylus)$/i.test(entry.name)) continue;
      const file = path.join(dir, entry.name);
      // A client-only module is exactly where the message tells people to put these imports, so never
      // point the failure at one: it cannot be what the server build choked on.
      if (isClientOnlySource(file)) continue;
      let source: string;
      try {
        source = await readFile(file, "utf8");
      } catch {
        continue;
      }
      for (const match of decodeAssetQuerySpecifier(source).matchAll(/["'`]([^"'`\n]*[?&](?:raw|inline|worker|sharedworker)(?:&[^"'`\n]*)?)["'`]/g)) {
        const suffix = /[?&](raw|inline|worker|sharedworker)/.exec(match[1]!)?.[1] ?? "raw";
        const message = unsupportedServerAssetQueryError(match[1]!, suffix, file).message;
        if (hintBase && path.basename(match[1]!.split(/[?#]/)[0]!) === hintBase) return message;
        fallback ??= message;
      }
    }
  }
  return fallback;
}

async function findUnresolvedAssetQueryInServerBundle(outDir: string): Promise<{ specifier: string; message: string } | null> {
  const bundleDir = path.join(outDir, "server-bundle");
  const queue = [bundleDir];
  while (queue.length > 0) {
    const dir = queue.shift()!;
    let entries: Array<{ name: string; isDirectory: () => boolean; isFile: () => boolean }>;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
        continue;
      }
      if (!entry.isFile() || !/\.mjs$/.test(entry.name)) continue;
      const code = decodeAssetQuerySpecifier(await readFile(full, "utf8"));
      const match = /(?:from|import)\s*\(?\s*["']([^"'\n]*[?&](?:raw|inline|worker|sharedworker)(?:&[^"'\n]*)?)["']/.exec(code);
      if (match) {
        const suffix = /[?&](raw|inline|worker|sharedworker)/.exec(match[1]!)?.[1] ?? "raw";
        return { specifier: match[1]!, message: unsupportedServerAssetQueryError(match[1]!, suffix).message };
      }
    }
  }
  return null;
}

/** Stops the build on the first module the content scan would not have read, with the sentence the guard wrote. */
function assertNoUnscannedInlinedModules(violations: string[]): void {
  if (violations.length > 0) {
    throw new ResuxCompileError(violations[0]);
  }
}

function serverAssetQueryGuard(): Plugin {
  return {
    name: "resux-server-asset-query-guard",
    enforce: "pre",
    resolveId(source: string, importer?: string) {
      const decoded = decodeAssetQuerySpecifier(source);
      const match = UNSUPPORTED_SERVER_ASSET_QUERY.exec(decoded);
      if (!match) return null;
      throw unsupportedServerAssetQueryError(decoded, match[1]!, importer);
    }
  };
}

/**
 * Whether a failed server bundle build is the islands' doing. Only a failure the bundler reports at an island's own
 * file, or at the entry generated for it, degrades to client-only; anything else (a broken handler, a bad asset query,
 * a module an island imports) is still a failed build, because silently serving a page without server rendering is
 * better than not building, but silently dropping an API route is not.
 */
/**
 * Exported for its test: the decision this makes decides whether a failed server build is retried without islands or
 * stops the build, and nothing exercised it.
 * @internal
 */
export function isIslandServerBuildFailure(error: unknown, islands: VueIslandRecord[], outDir: string): boolean {
  const candidate = error as { id?: unknown; loc?: { file?: unknown }; message?: unknown } | null;
  const places = [candidate?.id, candidate?.loc?.file, candidate?.message]
    .filter((value): value is string => typeof value === "string")
    .map((value) => normalizePath(value));
  // The bundler reports a path either absolute or relative to the working directory, so both forms count.
  const forms = (value: string): string[] => {
    const relative = path.relative(process.cwd(), value);
    return relative ? [normalizePath(value), normalizePath(relative)] : [normalizePath(value)];
  };
  const needles = [
    ...forms(path.join(outDir, "server", "vue-islands")),
    ...islands.flatMap((island) => forms(island.file))
  ];
  return places.some((place) => needles.some((needle) => place.includes(needle)));
}

/**
 * A `resuxjs/<subpath>` import is left out of the server bundle and resolved from the app's framework install when the
 * route runs. When the subpath is not in that install's dist, the route fails at request time with an error that names
 * the import, not the externalisation that dropped it. Say it while the bundle is built, once per subpath.
 */
const warnedMissingFrameworkSubpaths = new Set<string>();

/**
 * Where the app's framework install is, resolved the way Node resolves it.
 *
 * The resolution itself is `resolveInstalledPackage`, the same one the deploy step and the halal scan ask: three copies
 * of this answer - a hoisted install, an exports map that hides ./package.json, a store layout - drifted apart once
 * already, and a fix that reached one of them left the other two reporting an install that was right there.
 */
function resolveFrameworkInstall(root: string): { packageJsonPath: string; distRoot: string } | null {
  const installed = resolveInstalledPackage(root, "resuxjs");
  // Not resolvable from the app root at all. That is a different failure, reported where the install is checked.
  if (installed.status === "absent" || installed.root === null) return null;
  return { packageJsonPath: path.join(installed.root, "package.json"), distRoot: path.join(installed.root, "dist") };
}

function warnIfFrameworkSubpathIsNotInDist(specifier: string, root: string): void {
  if (specifier === "resuxjs" || warnedMissingFrameworkSubpaths.has(specifier)) return;
  const subpath = specifier.slice("resuxjs/".length);
  // A path into dist names the file it wants; it is not a package subpath this check can resolve.
  if (subpath.startsWith("dist/") || subpath.startsWith(".") || path.isAbsolute(subpath)) return;
  const install = resolveFrameworkInstall(root);
  // The framework does not resolve from the app root at all. That is a different failure, reported where the install is
  // checked, and it is not this subpath's absence.
  if (!install) return;
  // Every shape a built subpath takes: a file, or a directory with an index. `.mjs` beside `.js` because a package that
  // ships both names the one it means, and a reader that knows only `.js` calls a shipped subpath missing.
  const candidates = [`${subpath}.js`, `${subpath}/index.js`, `${subpath}.mjs`, `${subpath}/index.mjs`];
  if (candidates.some((candidate) => existsSync(path.join(install.distRoot, candidate)))) return;
  warnedMissingFrameworkSubpaths.add(specifier);
  // Name the files that were looked for, in the place they were looked for, in the one normalised form the rest of the
  // framework reports an installed path in: forward slashes, relative inside the app root, absolute outside it.
  const looked = candidates.map((candidate) => describeInstalledPath(root, path.join(install.distRoot, candidate)));
  const packageJson = describeInstalledPath(root, install.packageJsonPath);
  console.warn(
    `[resux] "${specifier}" is external to the server bundle, and the installed framework ships none of ${looked.join(", ")}: ` +
      `the route that imports it fails at request time with a module-not-found error naming that import. Import a subpath ` +
      `the installed resuxjs exports (${packageJson} lists them), or upgrade resuxjs if this subpath is newer than the ` +
      "installed version.",
  );
}

/**
 * The alias entries an app added on top of the framework's three, read from the config the client build ran with.
 *
 * Reading them there rather than from the module contributions is what makes a module's extendViteConfig and a
 * `vite:extendConfig` hook both count: both ran on that config, and that config is what the browser build resolved
 * with. The framework's own three are dropped here because islandServerAliases puts them first itself - keeping them
 * would list them twice, and an entry the app added for "@" or "~" has already been outranked by the framework's.
 */
function appResolveAliasEntries(
  config: { resolve?: { alias?: unknown } },
): Array<{ find: string | RegExp; replacement: string }> {
  const alias = config.resolve?.alias;
  const entries: Array<{ find: string | RegExp; replacement: string }> = Array.isArray(alias)
    ? alias.filter((entry): entry is { find: string | RegExp; replacement: string } => (
        Boolean(entry)
        && typeof entry === "object"
        && "find" in (entry as object)
        && typeof (entry as { replacement?: unknown }).replacement === "string"
      ))
    : alias && typeof alias === "object"
      // Vite also accepts the record form, and an app that assigns it replaces the framework's array wholesale.
      ? Object.entries(alias as Record<string, string>).map(([find, replacement]) => ({ find, replacement }))
      : [];
  return entries.filter((entry) => (
    !["@", "~"].includes(entry.find as string) && !isVueAliasFind(entry.find)
  ));
}

/**
 * The specifiers the island server build resolves itself rather than through Node: vue, and the app's own "@" and "~"
 * roots, then whatever else the app configured. The browser build resolves the same set, and an island whose markup is
 * rendered on the server has to resolve them the same way or its server render fails and it is served client-only.
 *
 * The framework's three stay first, in this order: alias matching is first-match-wins, so an app entry that names "@" or
 * "~" cannot outrank the root the framework documents. With no app entry the list is exactly the three, in the same
 * order, so an app that configures no alias builds the bundle it built before this list was plumbed through.
 * @internal
 */
export function islandServerAliases(
  root: string,
  appAliases: Array<{ find: string | RegExp; replacement: string }> = [],
): Array<{ find: string | RegExp; replacement: string }> {
  return [
    { find: /^vue$/, replacement: vueRuntimeEntry() },
    { find: "@", replacement: normalizePath(root) },
    { find: "~", replacement: normalizePath(root) },
    ...appAliases,
  ];
}

/** True for the /^vue$/ entry, which is never treated as an app alias: see isIslandServerAlias. */
function isVueAliasFind(find: string | RegExp): boolean {
  return find instanceof RegExp && find.source === "^vue$";
}

/**
 * What an alias rewrites this specifier to, or null when it does not match. String finds match the specifier itself or
 * a path under it, which is how the alias resolver matches them; a RegExp find replaces the way the resolver does.
 */
function aliasTarget(
  alias: { find: string | RegExp; replacement: string },
  id: string,
): string | null {
  if (typeof alias.find === "string") {
    if (id !== alias.find && !id.startsWith(`${alias.find}/`)) return null;
    return `${alias.replacement}${id.slice(alias.find.length)}`;
  }
  // A /g alias is stateful between test() calls, so the flag cannot be allowed to make the second question differ.
  alias.find.lastIndex = 0;
  const matches = alias.find.test(id);
  alias.find.lastIndex = 0;
  return matches ? id.replace(alias.find, alias.replacement) : null;
}

/**
 * True for a specifier one of the app's own aliases rewrites, matched the way the alias resolver matches it.
 *
 * The /^vue$/ entry is never consulted: "vue" has to stay external so the output's `paths` rewrite can map it to
 * "resuxjs/vue-runtime", which resolves through the app's own install. Resolving it here instead bakes the build
 * machine's absolute path into the artifact and the artifact stops being relocatable - the exact failure the `paths`
 * rewrite exists to prevent.
 * @internal
 */
export function isIslandServerAlias(
  id: string,
  root: string,
  appAliases: Array<{ find: string | RegExp; replacement: string }> = [],
): boolean {
  return islandServerAliases(root, appAliases).some((alias) => {
    if (isVueAliasFind(alias.find)) return false;
    const target = aliasTarget(alias, id);
    if (target === null) return false;
    // An alias that points into node_modules names a package Node resolves on its own, so it stays external: inlining
    // it would change the artifact for an app that aliases a package, which is not what this fix is about.
    return !target.includes("node_modules");
  });
}

/**
 * Where a file URL in the module graph is read from, or a refusal naming it.
 *
 * A file URL names a file on the machine that built the artifact. The external predicate used to call it a package - it
 * starts with neither "." nor "/" - and ship it, so the bundled server imported a path that exists only on the builder
 * and every route that reached it failed with ERR_MODULE_NOT_FOUND. Inlining is right for a file inside the app, which
 * is what the artifact carries anyway; a file outside the app root is refused by name, because inlining it would put the
 * build machine back into the deployment, which is the property the output's paths rewrite exists to keep.
 */
function resolveInlinedFileUrl(specifier: string, root: string, importer?: string): string {
  // The importer is the file someone has to open, so every refusal below names it as well as the file it points at.
  // It goes at the end of the message rather than inside the clause, where it split "which <specifier> names".
  const from = importer ? ` The import is in ${normalizePath(importer)}.` : "";
  let file: string;
  try {
    file = fileURLToPath(specifier);
  } catch {
    throw new Error(
      `[resux] the server bundle cannot read "${specifier}" as a file URL. A file: specifier has to name a file the ` +
        `build can read, for example one the compiler wrote with fileUrl().${from}`,
    );
  }
  const resolved = normalizePath(path.resolve(file));
  const appRoot = normalizePath(path.resolve(root));
  if (!isPathWithinBoundary(appRoot, resolved)) {
    throw new Error(
      `[resux] the server bundle will not inline ${resolved}, which "${specifier}" names: it is outside the app root ` +
        `(${appRoot}). An artifact that carries a file from outside the app only runs on the machine that built it. ` +
        `Move the file into the app, or import it as a package.${from}`,
    );
  }
  if (!existsSync(resolved)) {
    throw new Error(
      `[resux] the server bundle cannot read ${resolved}, which "${specifier}" names: the file is not there. A file: ` +
        `specifier is a path on the build machine, so the file has to exist when the build runs.${from}`,
    );
  }
  return resolved;
}

/**
 * True when a file URL names a file inside node_modules, which is a package path rather than a project file.
 *
 * The package rule below keeps a package external so Node resolves it from the app's own install, and the alias
 * plumbing keeps a package alias external for the same reason: a file URL that lands in node_modules is that same case,
 * so it stays external and nothing about it changes here.
 */
function fileUrlNamesInstalledFile(specifier: string): boolean {
  try {
    return normalizePath(path.resolve(fileURLToPath(specifier))).includes("/node_modules/");
  } catch {
    return false;
  }
}

async function buildServerBundle(
  root: string,
  outDir: string,
  compilesVueIslands = false,
  appAliases: Array<{ find: string | RegExp; replacement: string }> = [],
): Promise<void> {
  const serverInlinedModuleViolations: string[] = [];
  // Resolved once here, because the output directory cannot change during a build and resolveId runs for every import
  // in the graph. Same reason the input root below is resolved once.
  const outDirReal = canonicalModuleIdentityPath(outDir);
  // Per build: the ids this build asks about, resolved once each.
  const idSpellings = new Map<string, string>();
  try {
    await viteBuild({
      root,
      configFile: false,
      publicDir: false,
      appType: "custom",
      // An app with islands compiles their .vue files for the server too; an app without any builds exactly as before.
      plugins: [
        // A copy under server/imported/ is the same module as the source it was compiled from. Resolving it to that
        // source keeps one module id in the bundle, so a page render and an island render share the module's state
        // instead of each holding its own copy. The non-bundled server keeps importing the copies from Node.
        {
          name: "resux:imported-module-identity",
          enforce: "pre" as const,
          resolveId(id: string, importer?: string) {
            return resolveImportedModuleSource(id, importer, outDirReal, idSpellings);
          },
        },
        // A file URL is a path on the build machine, never a package: resolve it to the file it names so the build
        // inlines what the artifact would otherwise have to find at run time, and refuse the ones it cannot honour.
        {
          name: "resux:file-url-specifier",
          enforce: "pre" as const,
          resolveId(id: string, importer?: string) {
            return id.startsWith("file:") ? resolveInlinedFileUrl(id, root, importer) : null;
          },
        },
        halalInlinedModuleGuard(root, outDir, serverInlinedModuleViolations),
        serverAssetQueryGuard(),
        ...(compilesVueIslands ? [vuePlugin()] : []),
      ],
      // An island compiles for the server through the same resolvers the browser build uses, or its markup differs
      // between the two: the browser build serves assets under /__resux/ and resolves "vue", "@" and "~" itself, so the
      // server build does the same. Left alone for an app without islands, whose output must not change.
      ...(compilesVueIslands
        ? { base: "/__resux/", resolve: { alias: islandServerAliases(root, appAliases) } }
        : {}),
      clearScreen: false,
      logLevel: "warn",
      build: {
        ssr: path.join(outDir, "server", "manifest.mjs"),
        outDir: path.join(outDir, "server-bundle"),
        emptyOutDir: true,
        minify: "oxc",
        sourcemap: false,
        manifest: false,
        rollupOptions: {
          external: (id: string) => {
            // An alias target is not a package: "~/shared/probe" starts with neither "." nor "/", so the rule below
            // called it external before the alias resolver ever saw it, and the island's server chunk shipped a
            // specifier Node cannot resolve ("Cannot find package '~'"), which dropped the island to client-only.
            if (isIslandServerAlias(id, root, appAliases)) return false;
            // `?url` is resolved by the bundler, not by Node, so it must stay inside the build. Externalising it
            // leaves a specifier Node cannot resolve, and the page that imports it fails at request time with
            // "does not provide an export named 'default'". Other Vite suffixes are not covered here; ?raw and
            // ?inline on CSS are externalised by Vite's own SSR CSS handling and still fail at request time.
            if (VITE_ASSET_QUERY.test(id)) return false;
            if (id === "resuxjs" || id.startsWith("resuxjs/")) {
              warnIfFrameworkSubpathIsNotInDist(id, root);
              return true;
            }
            // A file URL names a path the build can read, not a package: externalising it ships a path that exists
            // only on the builder. resolveInlinedFileUrl decides whether it can be inlined, and refuses the ones it
            // cannot rather than leaving a dead specifier in the artifact.
            if (id.startsWith("file:")) return fileUrlNamesInstalledFile(id);
            if (id.includes("node_modules") || (!id.startsWith(".") && !path.isAbsolute(id))) return true;
            return false;
          },
          output: {
            format: "es",
            entryFileNames: "index.mjs",
            chunkFileNames: "chunks/[name]-[hash].mjs",
            // The chunk is imported by the built server at request time, so its vue imports have to resolve from the
            // app root. A bare "vue" does not resolve there under an isolated installer, and an absolute path resolves
            // only on the machine that built it: the output would stop being relocatable. Both are rewritten to the
            // framework's own subpaths, which resolve through the app's resuxjs install and carry one copy of vue.
            ...(compilesVueIslands
              ? {
                  paths: (id: string) =>
                    id === "vue"
                      ? "resuxjs/vue-runtime"
                      : id === "vue/server-renderer" || id === VUE_SERVER_RENDERER_ENTRY
                        ? "resuxjs/vue-server-renderer"
                        : id,
                }
              : {}),
          }
        }
      }
    });
  } catch (error) {
    if ((error as { resuxUnsupportedAssetQuery?: boolean } | null)?.resuxUnsupportedAssetQuery) {
      // The guard sees a specifier Vite already resolved, so it has no importer to name. Scan the sources for the
      // import instead, so the failure points at the file the project can open and edit.
      const specifier = (error as { resuxUnsupportedAssetQuerySpecifier?: string }).resuxUnsupportedAssetQuerySpecifier;
      const found = await findUnsupportedAssetQueryInProject(root, specifier);
      throw found ? new Error(found) : error;
    }
    if (error instanceof RangeError && /call stack/i.test(error.message)) {
      const found = await findUnsupportedAssetQueryInProject(root);
      if (found) throw new Error(found);
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Vite server build failed. Ensure vite is installed. ${message}`);
  }
  assertNoUnscannedInlinedModules(serverInlinedModuleViolations);
  const unresolved = await findUnresolvedAssetQueryInServerBundle(outDir);
  if (unresolved) {
    const found = await findUnsupportedAssetQueryInProject(root, unresolved.specifier);
    throw new Error(found ?? unresolved.message);
  }
}

/**
 * Stylesheets the client build wrote that nothing references: not imported by an entry chunk, and not named by any
 * chunk's module list or emitted code. A `?url` CSS import is the case that makes the second half necessary: it emits
 * the asset on purpose and never appears in `importedCss`, so treating that as an orphan would fail a legal build.
 */
/**
 * The stylesheets an island needs: the CSS its own chunk lists plus the CSS of every chunk that chunk imports.
 *
 * Vite splits the style of a component two islands share into a chunk of its own, and only that shared chunk lists the
 * stylesheet. Reading an island's own chunk alone therefore drops the CSS of every shared component it renders: the
 * build passes, the page links nothing, and the component hydrates with its scope attribute and none of its rules.
 * @internal
 */
export function collectIslandCssClosure(
  islandChunkFile: string,
  chunkCss: Map<string, string[]>,
  chunkImports: Map<string, string[]>,
): string[] {
  const seen = new Set<string>([islandChunkFile]);
  const queue = [islandChunkFile];
  const cssFiles = new Set<string>();
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const css of chunkCss.get(current) ?? []) cssFiles.add(css);
    for (const dependency of chunkImports.get(current) ?? []) {
      if (!seen.has(dependency)) {
        seen.add(dependency);
        queue.push(dependency);
      }
    }
  }
  return Array.from(cssFiles).sort((a, b) => a.localeCompare(b));
}

function isReferencedCssAsset(file: string, importedFiles: Set<string>, chunkText: string): boolean {
  if (importedFiles.has(file)) return true;
  const base = file.split("/").pop() ?? file;
  return chunkText.includes(file) || chunkText.includes(base);
}

function recordIslandCssClosures(
  islandEntryFiles: Record<string, string>,
  chunkCssByFile: Map<string, string[]>,
  chunkImportsByFile: Map<string, string[]>,
): Record<string, string[]> {
  const islandCss: Record<string, string[]> = {};
  for (const [name, file] of Object.entries(islandEntryFiles)) {
    const cssFiles = collectIslandCssClosure(file, chunkCssByFile, chunkImportsByFile);
    if (cssFiles.length > 0) {
      islandCss[name] = cssFiles.map((cssFile) => `/__resux/${cssFile}`);
    }
  }
  return islandCss;
}

/** @internal */
export function findUnreferencedCssAssets(
  emitted: Iterable<string>,
  imported: Iterable<string>,
  chunkText: string,
): string[] {
  const importedFiles = new Set(imported);
  return [...emitted]
    .filter((file) => !isReferencedCssAsset(file, importedFiles, chunkText))
    .sort((a, b) => a.localeCompare(b));
}

async function buildClientAssets(
  root: string,
  outDir: string,
  components: CompiledComponent[],
  plugins: CompiledPlugin[],
  middleware: CompiledMiddleware[],
  vueIslands: VueIslandRecord[],
  packageRegistry: ClientRuntimePackageRegistry,
  hooks?: ResuxHooks,
  contributions?: ResuxModuleContributions
): Promise<{
  runtimeClientSrc: string;
  entrySrc: Record<string, string>;
  islandCss: Record<string, string[]>;
  appResolveAliases: Array<{ find: string | RegExp; replacement: string }>;
}> {
  const inputRoot = path.join(outDir, "vite-client");
  // Vite canonicalizes module ids to real paths, so where the build root sits behind a symlink (/var -> /private/var on
  // macOS) the importer arrives in a different shape than inputRoot. Compare real paths on both sides.
  const realPath = (value: string): string => {
    // The platform's own realpath first: it is the only one that expands a Windows 8.3 short name, and the JavaScript
    // one resolves links and junctions while leaving the short name alone. A build root reached under its short name
    // would then not compare equal to the importer ids Vite canonicalises natively - the same disagreement the dev
    // server's "@"/"~" aliases had. The JavaScript realpath is the fallback where the platform's is missing or throws,
    // and a path that exists under neither keeps the spelling it was given.
    try {
      return normalizePath(typeof realpathSync.native === "function" ? realpathSync.native(value) : realpathSync(value));
    } catch {
      try {
        return normalizePath(realpathSync(value));
      } catch {
        return normalizePath(value);
      }
    }
  };
  const inputRootReal = realPath(inputRoot);
  // Entry modules are copies of app files placed under <out>/vite-client/<kind>/, so a relative import inside one of
  // them resolves against the generated folder instead of the directory of the file it was copied from. Remember where
  // each emitted entry came from so the resolver below can send its relative imports back to the source tree.
  const emittedEntryDirs = new Map<string, string>();
  const rememberEntryDir = (entryName: string, sourceFile: string) => {
    if (sourceFile) {
      emittedEntryDirs.set(entryName, path.dirname(sourceFile));
    }
  };
  for (const component of components) {
    rememberEntryDir(`handlers/${component.id}.mjs`, component.file);
  }
  for (const plugin of plugins.filter((entry) => entry.mode !== "server")) {
    rememberEntryDir(`plugins/${plugin.id}.mjs`, plugin.file);
  }
  for (const entry of middleware.filter((candidate) => candidate.mode !== "server")) {
    rememberEntryDir(`middleware/${entry.id}.mjs`, entry.file);
  }
  const runtimeInput = await writeViteClientRuntime(outDir, packageRegistry, false);
  const runtimeClientSource = (await readFile(runtimeInput, "utf8")) + "\n" + getClientRuntimeMediaSource();
  const runtimeClientFile = createRuntimeClientFileName(
    runtimeClientSource,
    [
    "vue",
    "resuxjs",
    ...packageRegistry.declared
  ]);
  const runtimeClientSrc = `/__resux/${runtimeClientFile}`;
  // The names the shared client runtime actually exports, so a browser module that imports anything else
  // from the framework specifiers fails the build here instead of the page.
  const clientRuntimeExports = collectClientRuntimeExports(runtimeClientSource);

  const input: Record<string, string> = {
    "runtime-client": runtimeInput
  };
  // Entry modules (handlers, plugins, middleware, Vue islands) are emitted under content-hashed names in the
  // immutable `runtime/` folder; this records which hashed file each fixed entry name became.
  const emittedEntries: Record<string, string> = {};
  // The stylesheet files each Vue island's own module imports, by island name. An island's scoped styles are not in
  // the page's CSS and its client module never imports them, so without this record the page cannot emit them and the
  // island renders unstyled until something else happens to load that file.
  type BundleChunk = { type: string; isEntry?: boolean; name?: string; fileName: string; code?: string; moduleIds?: string[]; modules?: Record<string, unknown>; imports?: string[] };
  type BundleState = {
    emittedCssAssets: Set<string>;
    referencedCssAssets: Set<string>;
    chunkReferenceText: string[];
    chunkCssByFile: Map<string, string[]>;
    chunkImportsByFile: Map<string, string[]>;
    emittedEntries: Record<string, string>;
    islandEntryFiles: Record<string, string>;
    dependencyChunks: Record<string, { sha256: string }>;
  };
  const emittedIslandCss: Record<string, string[]> = {};
  // The island entry chunk file names and each chunk's own imported CSS plus its static imports, read in the bundle hook
  // and used after it to record each island's CSS closure.
  const islandEntryFiles: Record<string, string> = {};
  const chunkCssByFile = new Map<string, string[]>();
  const chunkImportsByFile = new Map<string, string[]>();
  // Every stylesheet the client build writes, and every one some entry says it imports. A stylesheet in the first set
  // and not the second is one nothing loads: it is on disk, it is in no page, and the island it belongs to renders
  // unstyled with no error anywhere.
  const emittedCssAssets = new Set<string>();
  const referencedCssAssets = new Set<string>();
  // Module ids and emitted code of every chunk, for the stylesheet reference check: a `?url` CSS import emits an asset
  // and never appears in importedCss, so the asset is referenced by name in the chunk that imports it.
  const chunkReferenceText: string[] = [];
  // Chunks the bundler built only from installed packages, with the hash of their bytes. The Halal built-output
  // scan reads this to tell dependency code from code the project wrote. The origin comes from the bundler's own
  // module list for each chunk, not from a file path in the output.
  const dependencyChunks: Record<string, { sha256: string }> = {};
  const bundleState: BundleState = {
    emittedCssAssets,
    referencedCssAssets,
    chunkReferenceText,
    chunkCssByFile,
    chunkImportsByFile,
    emittedEntries,
    islandEntryFiles,
    dependencyChunks,
  };

  for (const component of components) {
    input[`handlers/${component.id}`] = path.join(inputRoot, "handlers", `${component.id}.mjs`);
  }

  for (const plugin of plugins.filter((entry) => entry.mode !== "server")) {
    input[`plugins/${plugin.id}`] = path.join(inputRoot, "plugins", `${plugin.id}.mjs`);
  }

  for (const entry of middleware.filter((candidate) => candidate.mode !== "server")) {
    input[`middleware/${entry.id}`] = path.join(inputRoot, "middleware", `${entry.id}.mjs`);
  }

  for (const island of vueIslands) {
    input[`vue-islands/${island.name}`] = path.join(inputRoot, "vue-islands", `${island.name}.mjs`);
  }

  try {
    const inlinedModuleViolations: string[] = [];
    const viteConfig: Record<string, unknown> = {
      root,
      configFile: false,
      publicDir: false,
      base: "/__resux/",
      appType: "custom",
      clearScreen: false,
      logLevel: "warn",
      plugins: [
        halalInlinedModuleGuard(root, outDir, inlinedModuleViolations),
        vuePlugin(),
        {
          name: "resux:emitted-entry-source-dir",
          enforce: "pre",
          async resolveId(
            this: { resolve: (source: string, importer?: string, options?: { skipSelf?: boolean }) => Promise<{ id: string } | null> },
            source: string,
            importer?: string,
          ) {
            if (!importer || !source.startsWith(".")) return null;
            const entryDir = emittedEntryDirs.get(normalizePath(path.relative(inputRootReal, realPath(importer.split("?")[0]))));
            if (!entryDir) return null;
            // Falls through to the default resolution when the file is not in the source tree, so a relative specifier
            // that really did mean a generated sibling still resolves the old way.
            const resolved = await this.resolve(path.resolve(entryDir, source), importer, { skipSelf: true });
            return resolved ? resolved.id : null;
          }
        },
        // Every module that imports the runtime by its fixed name is emitted importing the content-hashed file, so
        // the whole app shares one runtime instance and a new release never meets a stale cached runtime.
        {
          name: "resux:hashed-runtime-client",
          enforce: "pre",
          resolveId(id: string) {
            if (id === RUNTIME_CLIENT_LITERAL_SRC) return { id: runtimeClientSrc, external: true };
            // Page and shared-module code may import the setup composables from the bare "resuxjs"
            // specifier or from "resuxjs/runtime"; both reach the same delegating helpers, the way
            // compilePluginFile already rewrites both for a plugin's client source.
            if (CLIENT_RUNTIME_SPECIFIERS.has(id)) return { id: runtimeClientSrc, external: true };
            return null;
          }
        },
        // An aliased import of a name the client runtime does not export would leave the browser to throw
        // "does not provide an export named ..." on load, so the build stops with the name instead.
        {
          name: "resux:client-runtime-imports",
          // Known gap, left open on purpose: "export * from" and a namespace import are not checked, because
          // telling which names a star export really reaches needs the resolved module, and a guard that fires
          // on legitimate code is worse than the gap.
          transform(code: string, id: string) {
            const missing = findMissingClientRuntimeImports(code, id, clientRuntimeExports);
            if (missing.length > 0) {
              throw new ResuxCompileError(
                `Cannot import ${missing.join(", ")} from "resuxjs" or "resuxjs/runtime" in browser code: `
                + "the client runtime does not export it. Browser code can import the setup composables (useState, "
                + "useGlobalState, useAsyncData, useFetch, useRequestHeaders, useHead, useSeoMeta, apiURL, $fetch) and the "
                + "client enhancement helpers; a server-only helper belongs in a handler or a server middleware."
              );
            }
            return null;
          }
        },
        {
          name: "resux:record-hashed-entries",
          generateBundle(_options: unknown, bundle: Record<string, { type: string; isEntry?: boolean; name?: string; fileName: string; code?: string; moduleIds?: string[]; modules?: Record<string, unknown> }>) {
            const recordCssAsset = (chunk: BundleChunk, state: BundleState) => {
              if (chunk.type === "asset" && chunk.fileName.endsWith(".css")) {
                state.emittedCssAssets.add(chunk.fileName);
              }
            };
            const recordChunkCss = (chunk: BundleChunk, state: BundleState) => {
              const imported = (chunk as { viteMetadata?: { importedCss?: Set<string> } }).viteMetadata?.importedCss;
              state.chunkCssByFile.set(chunk.fileName, Array.from(imported ?? []));
              state.chunkImportsByFile.set(chunk.fileName, Array.from((chunk as { imports?: string[] }).imports ?? []));
              for (const file of imported ?? []) state.referencedCssAssets.add(file);
              for (const id of chunk.moduleIds ?? Object.keys(chunk.modules ?? {})) state.chunkReferenceText.push(id);
              if (typeof chunk.code === "string") state.chunkReferenceText.push(chunk.code);
            };
            const recordEntry = (chunk: BundleChunk, state: BundleState) => {
              if (!chunk.isEntry || !chunk.name || chunk.name === "runtime-client") return;
              state.emittedEntries[chunk.name] = `/__resux/${chunk.fileName}`;
              if (chunk.name.startsWith("vue-islands/")) {
                state.islandEntryFiles[chunk.name.slice("vue-islands/".length)] = chunk.fileName;
              }
            };
            const recordDependencyChunk = (chunk: BundleChunk, state: BundleState) => {
              if (typeof chunk.code !== "string") return;
              const moduleIds = chunk.moduleIds ?? Object.keys(chunk.modules ?? {});
              if (isDependencyOnlyChunk(moduleIds)) {
                state.dependencyChunks[chunk.fileName] = { sha256: createHash("sha256").update(chunk.code).digest("hex") };
              }
            };
            const recordBundleOutput = (bundle: Record<string, BundleChunk>, state: BundleState) => {
              for (const chunk of Object.values(bundle)) {
                recordCssAsset(chunk, state);
                if (chunk.type !== "chunk") continue;
                recordChunkCss(chunk, state);
                recordEntry(chunk, state);
                recordDependencyChunk(chunk, state);
              }
            };
            recordBundleOutput(bundle, bundleState);
          }
        },
        ...(contributions?.vitePlugins ?? [])
      ],
      resolve: {
        alias: [
          // Exact match. A string key also matches "vue/..." and rewrites a deep path into
          // "<vue.runtime.esm-bundler.js>/dist/vue.runtime.esm-bundler.js", which no longer loads: the framework's own
          // vue-runtime entry names that deep path, and so may a page.
          { find: /^vue$/, replacement: vueRuntimeEntry() },
          { find: "@", replacement: normalizePath(root) },
          { find: "~", replacement: normalizePath(root) }
        ]
      },
      build: {
        outDir: path.join(outDir, "client"),
        emptyOutDir: false,
        minify: "oxc",
        sourcemap: false,
        manifest: false,
        rollupOptions: {
          input,
          preserveEntrySignatures: "strict",
          external: (id: string) => id === runtimeClientSrc,
          output: {
            format: "es",
            entryFileNames: (chunk: { name: string }) => chunk.name === "runtime-client" ? runtimeClientFile : "runtime/[name].[hash].mjs",
            chunkFileNames: "chunks/[name]-[hash].mjs",
            assetFileNames: "assets/[name]-[hash][extname]"
          }
        }
      }
    };
    for (const extender of contributions?.viteConfigExtenders ?? []) {
      await extender(viteConfig);
    }
    if (hooks) {
      await hooks.callHook("vite:extendConfig", { config: viteConfig, dev: false });
    }
    // The aliases this build resolved with, read after every extender and hook has had its say: the island server build
    // resolves the same set so an island's markup does not depend on which build compiled it.
    const appResolveAliases = appResolveAliasEntries(viteConfig as { resolve?: { alias?: unknown } });
    const clientBuildResult = await viteBuild(viteConfig as Parameters<typeof viteBuild>[0]);
    assertNoUnscannedInlinedModules(inlinedModuleViolations);
    // `/__resux/assets/**` is served immutable, which is only safe while every file there has a content hash in its name.
    const unhashedAssets = await findUnhashedClientAssets(
      path.join(outDir, "client", "assets"),
      collectEmittedAssetNames(clientBuildResult),
    );
    if (unhashedAssets.length > 0) {
      throw new Error(
        `[resux] these files under /__resux/assets are not content-hashed, but that folder is served with an immutable cache, ` +
        `so a returning visitor would keep a previous deploy's copy: ${unhashedAssets.join(", ")}.`
      );
    }
    // An island's CSS is its own chunk's importedCss plus the importedCss of every chunk it imports: Vite splits the
    // style of a component two islands share into one chunk, and that stylesheet belongs to both islands even though
    // only the shared chunk lists it. Linking the island's own importedCss alone leaves those islands unstyled.
    Object.assign(emittedIslandCss, recordIslandCssClosures(islandEntryFiles, chunkCssByFile, chunkImportsByFile));

    const unreferencedCss = findUnreferencedCssAssets(emittedCssAssets, referencedCssAssets, chunkReferenceText.join("\n"));
    if (unreferencedCss.length > 0) {
      throw new Error(
        `[resux] these stylesheets were built but no entry references them, so nothing would load them: ` +
        `${unreferencedCss.join(", ")}. An island's styles must reach the page through its own module import.`
      );
    }
    await writeDependencyChunkManifest(outDir, dependencyChunks);
    // The fixed name stays as a thin re-import of the hashed file: pages cached by an earlier release
    // keep working, and old HTML plus fresh HTML share one runtime instance instead of evaluating two.
    // A byte copy would break whenever the entry imports sibling chunks through depth-relative specifiers.
    await writeFile(
      path.join(outDir, "client", "runtime-client.mjs"),
      `import "./${runtimeClientFile}";\n`,
      "utf8"
    );
    // Entry modules keep their fixed URL as a thin re-export of the hashed file, for the same reason: HTML cached
    // by an earlier release still resolves, and both URLs share one module instance.
    for (const [entryName, hashedSrc] of Object.entries(emittedEntries)) {
      const hashedFile = hashedSrc.replace(/^\/__resux\//, "");
      const stubFile = path.join(outDir, "client", `${entryName}.mjs`);
      const target = JSON.stringify(normalizePath(path.relative(path.dirname(stubFile), path.join(outDir, "client", hashedFile))));
      await mkdir(path.dirname(stubFile), { recursive: true });
      await writeFile(stubFile, `export * from ${target};\nexport { default } from ${target};\n`, "utf8");
    }
    return { runtimeClientSrc, entrySrc: emittedEntries, islandCss: emittedIslandCss, appResolveAliases };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith("[resux]")) {
      throw error;
    }
    throw new Error(`Vite client build failed. Ensure vite is installed. ${message}`);
  } finally {
    await rm(inputRoot, { recursive: true, force: true });
  }
}

// A chunk counts as dependency code only when the bundler built it from installed packages and nothing else:
// every module is under a node_modules folder (or a bundler helper such as `\0vite/preload-helper`), and at
// least one is a package module. A single module the project wrote makes the whole chunk the project's.
/** @internal */
export function isDependencyOnlyChunk(moduleIds: readonly string[]): boolean {
  let packageModules = 0;
  for (const id of moduleIds) {
    if (id.startsWith("\0")) {
      continue;
    }
    const file = id.split("?")[0].replace(/\\/g, "/");
    if (!/(^|\/)node_modules\//.test(file)) {
      return false;
    }
    packageModules += 1;
  }
  return packageModules > 0;
}

/** @internal */
export const DEPENDENCY_CHUNKS_MANIFEST = path.join("manifest", "dependency-chunks.json");

async function writeDependencyChunkManifest(outDir: string, chunks: Record<string, { sha256: string }>): Promise<void> {
  const file = path.join(outDir, DEPENDENCY_CHUNKS_MANIFEST);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify({ version: 1, chunks }, null, 2)}\n`, "utf8");
}

const RUNTIME_CLIENT_LITERAL_SRC = "/__resux/runtime-client.mjs";

// The specifiers a module can use for the setup composables. Both reach the shared client runtime: importing
// the runtime subpath from a browser module used to bundle the server runtime, which then cost the page chunk
// an extra 3.8 KB raw / 1.4 KB gzip and threw "useState() is only available while executing a Resux component
// setup" at click time.
const CLIENT_RUNTIME_SPECIFIERS = new Set(["resuxjs", "resuxjs/runtime"]);

function collectClientRuntimeExports(source: string): Set<string> {
  const parsed = ts.createSourceFile("client-runtime.mjs", source, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const names = new Set<string>();
  for (const statement of parsed.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          if (!element.isTypeOnly) names.add(element.name.text);
        }
      }
      continue;
    }
    const exported = ts.canHaveModifiers(statement)
      && Boolean(ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
    if (!exported) continue;
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) {
      if (statement.name) names.add(statement.name.text);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text);
      }
    }
  }
  return names;
}

function findMissingClientRuntimeImports(source: string, id: string, clientRuntimeExports: Set<string>): string[] {
  if (id.includes("/node_modules/") || id.includes("/__resux/") || id.startsWith("\0")) return [];
  if (!/resuxjs/.test(source)) return [];
  const parsed = ts.createSourceFile(id, source, ts.ScriptTarget.Latest, false, /\.[jt]sx$/.test(id) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const missing = new Set<string>();
  const check = (bindings: ts.NodeArray<ts.ImportSpecifier | ts.ExportSpecifier>) => {
    for (const element of bindings) {
      if (element.isTypeOnly) continue;
      const name = (element.propertyName ?? element.name).text;
      if (!clientRuntimeExports.has(name)) missing.add(name);
    }
  };
  for (const statement of parsed.statements) {
    if (ts.isImportDeclaration(statement)) {
      const specifier = statement.moduleSpecifier;
      if (!ts.isStringLiteral(specifier) || !CLIENT_RUNTIME_SPECIFIERS.has(specifier.text)) continue;
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) check(bindings.elements);
      continue;
    }
    if (ts.isExportDeclaration(statement) && !statement.isTypeOnly && statement.moduleSpecifier) {
      const specifier = statement.moduleSpecifier;
      if (!ts.isStringLiteral(specifier) || !CLIENT_RUNTIME_SPECIFIERS.has(specifier.text)) continue;
      if (statement.exportClause && ts.isNamedExports(statement.exportClause)) check(statement.exportClause.elements);
    }
  }
  return [...missing];
}

// The name depends on the generated runtime source, on the bundler version that minifies it and on the
// versions of the packages the runtime bundles, so it changes whenever the emitted bytes could change.
function createRuntimeClientFileName(source: string, dependencySpecifiers: string[] = []): string {
  const hash = createHash("sha256");
  hash.update(source);
  const names = new Set(dependencySpecifiers.map(packageNameFromSpecifier).filter((name) => name.length > 0));
  for (const name of [...names].sort((a, b) => a.localeCompare(b))) {
    hash.update(`\0${name}@${readPackageVersion(name)}`);
  }
  hash.update(`\0vite@${readPackageVersion("vite")}`);
  return `runtime/runtime-client.${hash.digest("hex").slice(0, 10)}.mjs`;
}

function packageNameFromSpecifier(specifier: string): string {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
}

/** The compiler's own directory: where a package the framework itself uses is resolved from. */
const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

/**
 * The version of a package the framework itself resolves, for the client runtime's cache key.
 *
 * Read from the install's directory rather than through `${name}/package.json`: a package whose "exports" lists subpaths
 * and nothing else has no such subpath, so this returned "" and the key lost the version it exists to carry - an upgrade
 * could then be served the runtime built from the version before it. `anchorDirectory` is the compiler's own directory
 * in production, and is a parameter so a test can point the same question at a fixture.
 *
 * Exported for that test, not for callers: the version of a package this module happens to bundle is not a promise the
 * framework makes to anyone importing resuxjs/compiler.
 * @internal
 */
export function readPackageVersion(name: string, anchorDirectory: string = moduleDirectory): string {
  const installed = resolveInstalledPackageFrom(anchorDirectory, name);
  if (installed.status !== "found") {
    return "";
  }
  try {
    const manifest = JSON.parse(readFileSync(path.join(installed.root, "package.json"), "utf8")) as { version?: unknown };
    return String(manifest.version ?? "");
  } catch {
    return "";
  }
}

async function writeViteClientRuntime(
  outDir: string,
  packageRegistry: ClientRuntimePackageRegistry,
  dev: boolean,
): Promise<string> {
  const runtimeInput = path.join(outDir, "vite-client", "runtime-client.mjs");
  await writeFile(
    runtimeInput,
    getClientRuntimeSource({
      dev,
      packageRegistry: {
        importers: packageRegistry.importers,
        css: packageRegistry.cssByPackage,
        declared: packageRegistry.declared,
        modes: packageRegistry.modes,
      },
    }),
    "utf8",
  );
  await writeFile(path.join(outDir, "vite-client", "media.mjs"), getClientRuntimeMediaSource(), "utf8");
  return runtimeInput;
}

// Which packages each enhancement imports, limited to packages that configure CSS. The client runtime reads this map
// from the manifest module and injects a package's stylesheet when that enhancement runs, which is what the cookbook
// promises: the CSS arrives together with the enhancement's own JavaScript.
/** @internal */
export async function resolveClientEnhancementPackages(
  entries: ClientEnhancementManifestEntry[],
  packageRegistry: ClientRuntimePackageRegistry,
): Promise<Record<string, string[]>> {
  const cssPackages = Object.keys(packageRegistry.cssByPackage);
  const packagesByEnhancement: Record<string, string[]> = {};
  if (cssPackages.length === 0) {
    return packagesByEnhancement;
  }
  for (const entry of entries) {
    let sourceText = "";
    try {
      sourceText = await readFile(entry.file, "utf8");
    } catch {
      continue;
    }
    const imported = new Set<string>();
    for (const record of collectPackageImportsFromSource(sourceText)) {
      const packageName = normalizePackageName(record.specifier);
      if (packageName && cssPackages.includes(packageName)) {
        imported.add(packageName);
      }
    }
    if (imported.size > 0) {
      packagesByEnhancement[entry.name] = [...imported].sort((a, b) => a.localeCompare(b));
    }
  }
  return packagesByEnhancement;
}

function createClientEnhancementManifestSource(
  entries: ClientEnhancementManifestEntry[],
  entrySrc?: Record<string, string>,
  packagesByEnhancement: Record<string, string[]> = {},
): string {
  const imports = entries
    .map((entry) => `import ${JSON.stringify(entrySrc?.[`plugins/${entry.id}`] ?? entry.src)};`)
    .join("\n");
  const names = [...new Set(entries.map((entry) => entry.name))];
  const lines = [`export const clientEnhancements = ${JSON.stringify(names, null, 2)};`];
  // A project with no enhancements gets exactly the manifest it got before this registry existed: no map, no global.
  if (entries.length > 0) {
    lines.push(`export const clientEnhancementPackages = ${JSON.stringify(packagesByEnhancement)};`);
    lines.push('if (typeof globalThis !== "undefined") {');
    lines.push("  globalThis.__RESUX_CLIENT_ENHANCEMENT_PACKAGES__ = clientEnhancementPackages;");
    lines.push("}");
  }
  const manifest = `${lines.join("\n")}\n`;
  return imports ? `${imports}\n\n${manifest}` : manifest;
}

async function writeClientEnhancementManifests(
  outDir: string,
  entries: ClientEnhancementManifestEntry[],
  entrySrc?: Record<string, string>,
  packagesByEnhancement: Record<string, string[]> = {},
): Promise<void> {
  const source = createClientEnhancementManifestSource(entries, entrySrc, packagesByEnhancement);
  await writeFile(path.join(outDir, "client-enhancements.mjs"), source, "utf8");
  for (const dir of ["vite-client", "client"]) {
    await mkdir(path.join(outDir, dir), { recursive: true });
    await writeFile(path.join(outDir, dir, "client-enhancements.mjs"), source, "utf8");
  }
}

export async function compileVueFile(file: string, options: { id: string; name?: string; outDir?: string; autoImports?: Array<{ from: string; name: string }>; componentModules?: Map<string, string>; islandNames?: string[] }): Promise<CompiledComponent> {
  const source = await readFile(file, "utf8");
  return compileVueSource(source, {
    file,
    id: options.id,
    name: options.name ?? pascalCase(path.basename(file, ".vue")),
    outDir: options.outDir,
    autoImports: options.autoImports,
    componentModules: options.componentModules,
    islandNames: options.islandNames
  });
}

function assertTranspilableScript(script: string, file: string): void {
  if (!script.trim()) {
    return;
  }
  const result = ts.transpileModule(script, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022
    },
    reportDiagnostics: true
  });
  const error = result.diagnostics?.find((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (!error) {
    return;
  }
  const message = ts.flattenDiagnosticMessageText(error.messageText, "\n");
  throw new ResuxCompileError(message, locationFromOffset(file, script, error.start ?? 0));
}

export function compileVueSource(source: string, options: { file: string; id: string; name: string; outDir?: string; autoImports?: Array<{ from: string; name: string }>; componentModules?: Map<string, string>; islandNames?: string[] }): CompiledComponent {
  const parsed = parseSfc(source, { filename: options.file });
  const descriptor = parsed.descriptor;

  if (!descriptor.template) {
    throw new ResuxCompileError("Resux components need a <template> block.", locationFromOffset(options.file, source, 0));
  }

  const script = withAutoImportedNames(descriptor.scriptSetup?.content ?? "", options.file, options.autoImports ?? [], descriptor.template.content);
  // A script the compiler cannot transpile is a compile error, not a module: without this the build writes invalid
  // JavaScript and the first request dies with Node's own "Unexpected token" stack, naming neither file nor line.
  // The script text is what gets diagnosed; the generated module is not, because it contains syntax of its own.
  assertTranspilableScript(script, options.file);
  const templateBindings = inferTemplateBindings(script, options.file);
  const template = compileTemplate(descriptor.template.content, options.file, templateBindings.refs, templateBindings.refProperties, templateBindings.plainValues, templateBindings.mutableLocals, options.islandNames ? new Set(options.islandNames) : undefined);
  const analysis = analyzeScript(script, options.file, template.inlineHandlers, options.componentModules);
  const compiledStyles = compileSfcStyles(descriptor.styles, {
    id: options.id,
    file: options.file
  });
  validateTemplateHandlers(template.handlers, analysis, options.file, source, template.allLocals);
  const serverSource = createComponentModuleSource({
    id: options.id,
    name: options.name,
    file: options.file,
    template: template.nodes,
    templateRefs: template.templateRefs,
    templateForRefs: template.templateForRefs,
    analysis,
    styles: compiledStyles.styles,
    styleScopeId: compiledStyles.styleScopeId,
    client: false,
    expressions: template.expressions,
    outDir: options.outDir,
    componentModules: options.componentModules
  });
  const clientSource = createComponentModuleSource({
    id: options.id,
    name: options.name,
    file: options.file,
    template: template.nodes,
    templateRefs: template.templateRefs,
    templateForRefs: template.templateForRefs,
    analysis,
    styles: compiledStyles.styles,
    styleScopeId: compiledStyles.styleScopeId,
    client: true,
    expressions: template.expressions,
    outDir: options.outDir,
    componentModules: options.componentModules
  });

  return {
    id: options.id,
    name: options.name,
    file: options.file,
    serverSource,
    clientSource,
    template: template.nodes,
    templateRefs: template.templateRefs,
    templateForRefs: template.templateForRefs,
    handlers: [...new Set(template.handlers.map((event) => event.handler))],
    styles: compiledStyles.styles,
    styleScopeId: compiledStyles.styleScopeId,
    meta: analysis.pageMeta,
    expressions: template.expressions
  };
}

function compileSfcStyles(
  styleBlocks: SFCStyleBlock[],
  options: { id: string; file: string }
): { styles: ComponentStyle[]; styleScopeId?: string } {
  const scopeId = `rx-s-${options.id}`;
  const styles: ComponentStyle[] = [];
  let hasScopedStyles = false;

  for (let index = 0; index < styleBlocks.length; index++) {
    const style = styleBlocks[index];
    const lang = style.lang ?? (typeof style.attrs.lang === "string" ? style.attrs.lang : undefined);

    if (lang && lang !== "css") {
      throw new ResuxCompileError(
        `Resux <style> only supports plain CSS in resumable components. Unsupported lang "${lang}".`,
        styleBlockLocation(options.file, style)
      );
    }
    if (style.module) {
      throw new ResuxCompileError(
        "Resux <style module> is not supported in resumable components yet.",
        styleBlockLocation(options.file, style)
      );
    }
    if (style.src) {
      throw new ResuxCompileError(
        "Resux <style src> is not supported in resumable components yet.",
        styleBlockLocation(options.file, style)
      );
    }

    const result = compileStyle({
      id: scopeId,
      filename: options.file,
      source: style.content,
      scoped: Boolean(style.scoped),
      isProd: true
    });

    if (result.errors.length > 0) {
      const error = result.errors[0];
      const message = error instanceof Error ? error.message : String(error);
      throw new ResuxCompileError(message, styleBlockLocation(options.file, style));
    }

    const css = result.code.trim();
    if (!css) {
      continue;
    }

    hasScopedStyles ||= Boolean(style.scoped);
    styles.push({
      id: `${options.id}-${index}`,
      css,
      scoped: Boolean(style.scoped)
    });
  }

  return {
    styles,
    styleScopeId: hasScopedStyles ? `data-v-${scopeId}` : undefined
  };
}

function styleBlockLocation(file: string, style: SFCStyleBlock): CompileErrorLocation {
  return {
    file,
    line: style.loc.start.line,
    column: style.loc.start.column
  };
}

const warnedUnroutablePages = new Set<string>();

/** Test hook: the warning is once per file per process.
 * @internal
 */
export function resetUnroutablePageWarnings(): void {
  warnedUnroutablePages.clear();
}

/**
 * A page file whose name contains a bracket segment the router cannot parse still becomes a route, but at
 * a literal path with the brackets left in it, so every URL a person would ask for 404s. Nothing else says
 * so, which turns a typo into a silent missing feature. Say once per file what it was served at and what
 * the router does support.
 */
function warnUnroutablePageOnce(file: string, routePath: string, segment: string): void {
  if (warnedUnroutablePages.has(file)) {
    return;
  }
  warnedUnroutablePages.add(file);
  const shown = normalizePath(path.relative(process.cwd(), file));
  console.warn(
    `[resux] page "${shown}" is served at "${routePath}", which no request will reach: the segment "${segment}" is not a supported route pattern. Supported: "index.vue", "[id].vue" for a dynamic segment, and "[...slug].vue" for a catch-all. Rename the file, or move it out of pages/ if it is not a page.`
  );
}

export function createRouteManifest(
  root: string,
  files: string[],
  idByFile?: Map<string, string>,
  compiledByFile?: Map<string, CompiledComponent>
): RouteManifestRecord[] {
  return files
    .map((file, index) => {
      const normalizedRoot = normalizePath(path.resolve(root));
      const normalizedFile = normalizePath(path.resolve(file));
      const appPagesRoot = `${normalizedRoot}/app/pages/`;
      const pagesRoot = `${normalizedRoot}/pages/`;
      const relative = normalizedFile.startsWith(appPagesRoot)
        ? normalizedFile.slice(appPagesRoot.length)
        : normalizedFile.startsWith(pagesRoot)
          ? normalizedFile.slice(pagesRoot.length)
          : normalizePath(path.relative(path.join(root, "pages"), file));
      const withoutExtension = relative.replace(/\.vue$/, "");
      const parts = withoutExtension.split("/");
      const params: string[] = [];
      const routeParts = parts
        .filter((part, partIndex) => !(part === "index" && partIndex === parts.length - 1))
        .map((part) => {
          const catchAllMatch = /^\[\.\.\.([A-Za-z0-9_]+)\]$/.exec(part);
          if (catchAllMatch) {
            params.push(catchAllMatch[1]);
            return `:${catchAllMatch[1]}*`;
          }
          const match = /^\[([A-Za-z0-9_]+)\]$/.exec(part);
          if (match) {
            params.push(match[1]);
            return `:${match[1]}`;
          }
          return part;
        });
      const routePath = `/${routeParts.join("/")}`.replace(/\/$/, "") || "/";
      const unsupportedSegment = routeParts.find((part) => /[[\]]/.test(part));
      if (unsupportedSegment !== undefined) {
        warnUnroutablePageOnce(file, routePath, unsupportedSegment);
      }

      return {
        id: `r${index}`,
        path: routePath,
        file,
        params,
        componentId: idByFile?.get(file) ?? `m${index}`,
        meta: compiledByFile?.get(file)?.meta
      };
    })
    .sort((a, b) => routeScore(b.path) - routeScore(a.path) || a.path.localeCompare(b.path));
}

async function ensureServerComponentModules(outDir: string, components: CompiledComponent[]): Promise<void> {
  for (const component of components) {
    const file = path.join(outDir, "server", `${component.id}.mjs`);
    if (await existsFile(file)) {
      continue;
    }
    await writeFile(file, component.serverSource, "utf8");
  }
}

function localizeRouteManifest(routes: RouteManifestRecord[], runtimeConfig: Record<string, unknown>): RouteManifestRecord[] {
  const i18n = readRuntimeI18nConfig(runtimeConfig);
  if (!i18n) {
    return routes;
  }

  const localeCodes = i18n.strategy === "no_prefix"
    ? [i18n.defaultLocale]
    : i18n.locales.map((locale) => locale.code);
  const localized: RouteManifestRecord[] = [];
  const seenPaths = new Set<string>();

  for (const route of routes) {
    for (const localeCode of localeCodes) {
      const localizedPath = buildLocalePath(route.path, localeCode, i18n);
      if (seenPaths.has(localizedPath)) {
        continue;
      }
      seenPaths.add(localizedPath);
      localized.push({
        ...route,
        path: localizedPath,
        id: route.id
      });
    }
  }

  return localized
    .sort((a, b) => routeScore(b.path) - routeScore(a.path) || a.path.localeCompare(b.path))
    .map((route, index) => ({
      ...route,
      id: `r${index}`
    }));
}

function readRuntimeI18nConfig(runtimeConfig: Record<string, unknown>): ResuxI18nRuntimeConfig | null {
  const directPublicConfig = isPlainObject(runtimeConfig.public)
    ? runtimeConfig.public
    : null;
  const nestedRuntimeConfig = isPlainObject(runtimeConfig.runtimeConfig)
    ? runtimeConfig.runtimeConfig
    : null;
  const nestedPublicConfig = nestedRuntimeConfig && isPlainObject(nestedRuntimeConfig.public)
    ? nestedRuntimeConfig.public
    : null;
  const publicConfig = directPublicConfig ?? nestedPublicConfig;
  if (!publicConfig) {
    return null;
  }
  const i18n = publicConfig.i18n;
  return normalizeI18nRuntimeConfig(i18n);
}

// Refs inside v-for subtrees resolve to one element per iteration, so they
// must always read back as an array, even for a single rendered item.
function collectTemplateForRefs(nodes: TemplateNode[], insideFor = false, out: Set<string> = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (!node || node.type !== "element") {
      continue;
    }
    const nowInsideFor = insideFor || Boolean(node.for);
    if (nowInsideFor && node.ref) {
      out.add(node.ref);
    }
    if (Array.isArray(node.children)) {
      collectTemplateForRefs(node.children, nowInsideFor, out);
    }
  }
  return out;
}

function compileTemplate(
  template: string,
  file: string,
  templateRefBindings: Set<string> = new Set(),
  refPropertyBindings: Map<string, readonly string[]> = new Map(),
  plainValues: ReadonlySet<string> = new Set(),
  mutableLocals: ReadonlySet<string> = new Set(),
  islandNames?: ReadonlySet<string>
): {
  nodes: TemplateNode[];
  handlers: TemplateEvent[];
  inlineHandlers: GeneratedHandler[];
  expressions: { id: string; original: string; transformed: string; locals: string[]; foldedRawText?: boolean }[];
  allLocals: string[];
  templateRefs: string[];
  templateForRefs: string[];
} {
  const ast = parseTemplate(template, { comments: false });
  const state: CompileTemplateState = {
    file,
    templateRefBindings,
    refPropertyBindings,
    plainValues,
    templateRefs: new Set<string>(),
    bindingIndex: 0,
    inlineHandlerIndex: 0,
    handlers: [],
    inlineHandlers: [],
    expressions: [],
    activeLocals: [],
    allLocals: new Set<string>(),
    mutableLocals
  };

  const nodes = compileTemplateChildren(ast.children, state);
  warnUnkeyedForComponents(nodes, file, false, new Set<string>(), new Set<string>(), new Set<string>(), new Set<string>(), islandNames);
  return {
    nodes,
    handlers: state.handlers,
    inlineHandlers: state.inlineHandlers,
    expressions: state.expressions,
    allLocals: Array.from(state.allLocals),
    templateRefs: Array.from(state.templateRefs),
    templateForRefs: Array.from(collectTemplateForRefs(nodes))
  };
}

// Only `to="#teleports"` puts teleported content in the server HTML. For any other literal target the server writes the
// content inside a comment and the browser runtime places it, so visitors without JavaScript and crawlers do not see it.
// A bound `:to` cannot be checked here, and an element with `disabled` renders in place.
function warnClientPlacedTeleport(node: TemplateNode & { type: "element" }, file: string, seen: Set<string>): void {
  if (node.tag.toLowerCase() !== "teleport" || node.attrs.some((attr) => attr.name === "disabled")) return;
  const to = node.attrs.find((attr) => attr.name === "to");
  if (!to || to.kind !== "static" || to.value.trim() === "#teleports" || seen.has(to.value)) return;
  seen.add(to.value);
  console.warn(
    `\x1b[33m[resux] ${file}: <Teleport to="${to.value}"> content is placed by the browser, so it is not in the server HTML and is not seen without JavaScript or by crawlers. Use to="#teleports" if it must be.\x1b[0m`,
  );
}

// The triggers an island understands. An unrecognised value falls back to "immediate" at runtime, which is the most
// expensive behaviour a trigger can have: the island mounts, and downloads, at load. A typo should say so at build time
// rather than cost every visitor the download.
const VUE_ISLAND_TRIGGERS = ["immediate", "visible", "interaction", "idle", "page-load", "manual"] as const;

function warnUnknownIslandTrigger(node: TemplateNode & { type: "element" }, file: string, seen: Set<string>): void {
  if (node.tag.toLowerCase() !== "vueisland") return;
  const trigger = node.attrs.find((attr) => attr.name === "trigger");
  if (!trigger || trigger.kind !== "static") return;
  const value = trigger.value.trim();
  if (!value || (VUE_ISLAND_TRIGGERS as readonly string[]).includes(value)) return;
  const key = `${file}:${value}`;
  if (seen.has(key)) return;
  seen.add(key);
  console.warn(
    `\x1b[33m[resux] ${file}: <VueIsland trigger="${value}"> is not a trigger Resux knows, so it falls back to "immediate" and the island mounts, and downloads, at page load. Use one of: ${VUE_ISLAND_TRIGGERS.join(", ")}.\x1b[0m`,
  );
}

// An island is discovered from a file, and the page names it. A name with no island behind it renders a container with
// the props on it and never mounts: the browser has no module to load, so the island is silently absent while the build
// looks fine. A name assembled at runtime cannot be checked, so this warns rather than fails.
function warnUnknownIslandName(
  node: TemplateNode & { type: "element" },
  file: string,
  islandNames: ReadonlySet<string>,
  seen: Set<string>,
): void {
  if (node.tag.toLowerCase() !== "vueisland") return;
  const nameAttr = node.attrs.find((attr) => attr.name === "name");
  if (!nameAttr || nameAttr.kind !== "static") return;
  const name = nameAttr.value.trim();
  if (!name || islandNames.has(name)) return;
  const key = `${file}:${name}`;
  if (seen.has(key)) return;
  seen.add(key);
  // The names that do exist, because the name an island mounts under is not the file name a reader sees: a file at
  // islands/vue/a/b/Deep.vue is ABDeep, so name="Deep" is a silent non-mount that this list turns into a visible one.
  // Five names, then a count: an app with forty islands and one typo would otherwise get a forty-name line per
  // unresolved name, on every build and again on every rebuild in watch mode, and a warning that long stops being read.
  const MAX_NAMED_ISLANDS = 5;
  const available = [...islandNames].sort((left, right) => left.localeCompare(right));
  const named = available.slice(0, MAX_NAMED_ISLANDS);
  const remaining = available.length - named.length;
  const availableSentence = available.length === 0
    ? " This project defines no islands."
    : ` Islands in this project: ${named.join(", ")}${remaining > 0 ? `, and ${remaining} more` : ""}.`;
  // The list is capped, so with fifteen islands a typo can name a line that does not include the island it meant. The
  // suggestion is computed over every name, not the five shown, so the name the reader has to write is on the line
  // even when it is not in the list.
  const suggestion = closestIslandName(name, available);
  // With a suggestion the fix comes first, where the reader meets the fault, and the line no longer names the misspelled
  // path it would have to move to: pointing at `islands/vue/<typo>.vue` while the same sentence says the right name is
  // how a reader ends up creating the file the warning was about.
  const guidance = suggestion
    ? ` Did you mean ${suggestion}? Resux discovers islands under islands/vue, and a file at islands/vue/admin/Counter.vue is named AdminCounter.`
    : ` Resux discovers islands under islands/vue, so islands/vue/${name}.vue would be one, and a file at islands/vue/admin/Counter.vue is named AdminCounter.`;
  console.warn(
    `\x1b[33m[resux] ${file}: <VueIsland name="${name}"> has no island by that name, so the page renders its container and the island never mounts.${guidance}${availableSentence} A name built at runtime cannot be checked, which is why this is a warning.\x1b[0m`,
  );
}

// The island a typed name most likely meant. One name the typed name is a prefix of is the strongest signal - the
// reader stopped typing - and a single edit or two away is the next. Two or more prefix matches are ambiguous and get
// no suggestion rather than a guess: a wrong "Did you mean" costs the reader more than silence.
function closestIslandName(name: string, available: readonly string[]): string | undefined {
  const lower = name.toLowerCase();
  const prefixed = available.filter((candidate) => candidate.toLowerCase().startsWith(lower));
  if (prefixed.length === 1) {
    return prefixed[0];
  }
  if (prefixed.length > 1) {
    return undefined;
  }
  let nearest: string | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  let tied = false;
  for (const candidate of available) {
    const distance = editDistance(lower, candidate.toLowerCase());
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = candidate;
      tied = false;
    } else if (distance === nearestDistance && nearest !== undefined) {
      // Two islands equally close: the same rule as two sharing the prefix. Picking whichever came first is a guess, and
      // a wrong "Did you mean" is the cost this whole rule exists to avoid.
      tied = true;
    }
  }
  if (tied) {
    return undefined;
  }
  // Two edits, or a third of the typed name on longer names: enough for a transposition or a dropped letter, short of
  // pairing two names that have nothing to do with each other. A name of three characters or fewer gets one edit
  // instead, because two edits on `Q` or `Tab` reaches names that have nothing to do with it.
  const limit = name.length <= 3 ? 1 : Math.max(2, Math.floor(name.length / 3));
  return nearest !== undefined && nearestDistance <= limit ? nearest : undefined;
}

// Levenshtein distance, two rows at a time. Names are short and the list is bounded, so the plain form is enough.
function editDistance(left: string, right: string): number {
  if (left === right) {
    return 0;
  }
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

// A component inside v-for without :key is matched by position (like Vue without :key), so reordering or
// removing items moves its state onto the wrong item. Built-in tags are skipped: they hold no state of their own.
const UNKEYED_FOR_WARNING_SKIP = /^(Resux|Nuxt|Router|Icon$|ClientOnly$|Teleport$|Transition|KeepAlive$|Suspense$)/;

function warnUnkeyedForComponents(
  nodes: TemplateNode[],
  file: string,
  insideFor = false,
  seen: Set<string> = new Set<string>(),
  seenSlots: Set<string> = new Set<string>(),
  seenTeleports: Set<string> = new Set<string>(),
  seenIslandTriggers: Set<string> = new Set<string>(),
  islandNames?: ReadonlySet<string>,
  seenIslandNames: Set<string> = new Set<string>(),
): void {
  for (const node of nodes) {
    if (!node || node.type !== "element") continue;
    warnClientPlacedTeleport(node, file, seenTeleports);
    warnUnknownIslandTrigger(node, file, seenIslandTriggers);
    if (islandNames) warnUnknownIslandName(node, file, islandNames, seenIslandNames);
    const nowInsideFor = insideFor || Boolean(node.for);
    const isStatefulComponent =
      nowInsideFor && ((/^[A-Z]/.test(node.tag) && !UNKEYED_FOR_WARNING_SKIP.test(node.tag)) || node.tag === "component");
    if (isStatefulComponent && !node.attrs.some((attr) => attr.name === "key") && !seen.has(node.tag)) {
      seen.add(node.tag);
      console.warn(
        `\x1b[33m[resux] ${file}: <${node.tag}> inside v-for has no :key. Its state is matched by position, so reordering or removing items moves state onto the wrong item. Add :key with a stable id.\x1b[0m`,
      );
    }
    if (isStatefulComponent && Object.keys(node.slots ?? {}).length > 0 && !seenSlots.has(node.tag)) {
      seenSlots.add(node.tag);
      console.warn(
        `\x1b[33m[resux] ${file}: <${node.tag}> inside v-for has slot content. Its local state restarts when that slot content changes, and always when a scoped slot is used. Keep state that must survive in the parent.\x1b[0m`,
      );
    }
    if (Array.isArray(node.children)) warnUnkeyedForComponents(node.children, file, nowInsideFor, seen, seenSlots, seenTeleports, seenIslandTriggers, islandNames, seenIslandNames);
    // Slot content of a component is moved out of children into slots.
    for (const slot of Object.values(node.slots ?? {})) {
      if (Array.isArray(slot.children)) warnUnkeyedForComponents(slot.children, file, nowInsideFor, seen, seenSlots, seenTeleports, seenIslandTriggers, islandNames, seenIslandNames);
    }
  }
}

function compileTemplateChildren(children: TemplateChildNode[], state: CompileTemplateState): TemplateNode[] {
  const nodes: TemplateNode[] = [];
  let conditionalChainExpressions: string[] | null = null;

  for (const child of children) {
    if (child.type === NodeTypes.ELEMENT) {
      const conditionalDirective = resolveConditionalDirective(child, state);
      if (!conditionalDirective) {
        conditionalChainExpressions = null;
        const compiledNode = compileTemplateNode(child, state);
        if (compiledNode) {
          nodes.push(compiledNode);
        }
        continue;
      }

      if (conditionalDirective.kind === "if") {
        const expressionResult = transformTemplateExpressionCode(
          conditionalDirective.expression!,
          state.templateRefBindings,
          state.file,
          conditionalDirective.directive,
          state.refPropertyBindings,
          { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true }
        );
        conditionalChainExpressions = [expressionResult.transformed];
        const compiledNode = compileTemplateNode(child, state, { ifExpressionOverride: expressionResult.transformed });
        if (compiledNode) {
          nodes.push(compiledNode);
        }
        continue;
      }

      if (!conditionalChainExpressions || conditionalChainExpressions.length === 0) {
        throw new ResuxCompileError(
          `v-${conditionalDirective.kind} must follow a sibling with v-if or v-else-if.`,
          locationFromVueNode(state.file, conditionalDirective.directive),
        );
      }

      if (conditionalDirective.kind === "else-if") {
        const branchExpressionResult = transformTemplateExpressionCode(
          conditionalDirective.expression!,
          state.templateRefBindings,
          state.file,
          conditionalDirective.directive,
          state.refPropertyBindings,
          { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true }
        );
        const expression = `${buildConditionalChainGuard(conditionalChainExpressions)} && (${branchExpressionResult.transformed})`;
        conditionalChainExpressions.push(branchExpressionResult.transformed);
        const compiledNode = compileTemplateNode(child, state, { ifExpressionOverride: expression });
        if (compiledNode) {
          nodes.push(compiledNode);
        }
        continue;
      }

      const expression = buildConditionalChainGuard(conditionalChainExpressions);
      conditionalChainExpressions = null;
      const compiledNode = compileTemplateNode(child, state, { ifExpressionOverride: expression });
      if (compiledNode) {
        nodes.push(compiledNode);
      }
      continue;
    }

    if (child.type !== NodeTypes.TEXT || child.content.trim().length > 0) {
      conditionalChainExpressions = null;
    }

    const compiledNode = compileTemplateNode(child, state);
    if (compiledNode) {
      nodes.push(compiledNode);
    }
  }

  return nodes;
}

function buildConditionalChainGuard(expressions: string[]): string {
  return expressions.map((expression) => `!(${expression})`).join(" && ");
}

function resolveConditionalDirective(node: ElementNode, state: CompileTemplateState): ConditionalDirectiveInfo | null {
  let conditional: ConditionalDirectiveInfo | null = null;
  for (const prop of node.props) {
    if (prop.type !== NodeTypes.DIRECTIVE) {
      continue;
    }
    if (prop.name !== "if" && prop.name !== "else-if" && prop.name !== "else") {
      continue;
    }
    if (conditional) {
      throw new ResuxCompileError(
        "Only one conditional directive is allowed per element.",
        locationFromVueNode(state.file, prop),
      );
    }

    const expression = expressionContent(prop.exp).trim();
    if ((prop.name === "if" || prop.name === "else-if") && expression.length === 0) {
      throw new ResuxCompileError(
        `v-${prop.name} needs an expression.`,
        locationFromVueNode(state.file, prop),
      );
    }
    if (prop.name === "else" && expression.length > 0) {
      throw new ResuxCompileError(
        "v-else does not accept an expression.",
        locationFromVueNode(state.file, prop),
      );
    }

    conditional = {
      kind: prop.name,
      directive: prop,
      expression: expression.length > 0 ? expression : undefined,
    };
  }

  return conditional;
}

function expressionContent(node: unknown): string {
  if (node && typeof node === "object" && "content" in node && typeof node.content === "string") {
    return node.content;
  }
  return "";
}

// Content of these elements is text to the HTML parser, so a span cannot carry a text binding inside them: a textarea
// submits the wrapper markup as its value and an option loses the tag. The whole content is folded into one
// interpolation here, so the runtime writes a single value into the element and a single patch updates it, whatever
// mix of static text and bindings the template had. Whitespace-only text is template formatting, not content, so it
// is not part of the value. Script and style are absent on purpose: the parser hands their content over as one text
// node, so an interpolation inside them never becomes a binding to fold.
const RAW_TEXT_CONTENT_TAGS = new Set([
  "textarea", "title", "option", "noscript",
  "xmp", "iframe", "noembed", "noframes", "plaintext",
]);

// The parser hands script and style content over as one text node, so `{{ note }}` inside them never becomes a
// binding and the braces reach the page literally. Nothing can be folded or escaped there, so the only honest thing
// to do is say it at build time and name the route that does work: the head config emits real script and style tags.
const RAW_TEXT_BINDLESS_TAGS = new Set(["script", "style"]);

function warnBindingInScriptOrStyle(tag: string, children: TemplateChildNode[], file: string): void {
  const name = String(tag || "").toLowerCase();
  if (!RAW_TEXT_BINDLESS_TAGS.has(name)) {
    return;
  }
  const text = children.map((child) => (child.type === NodeTypes.TEXT ? child.content : "")).join("");
  if (!text.includes("{{")) {
    return;
  }
  console.warn(
    `[resux] Warning: an interpolation inside <${name}> is not supported: the parser reads its content as raw text, ` +
    `so "{{ }}" reaches the page literally. Use the head config, such as useHead({ ${name}: [...] }), to add ` +
    `${name} content. If you meant a literal "{{", ignore this warning. (${file})`,
  );
}

function foldRawTextChildren(tag: string, children: TemplateNode[], state: CompileTemplateState): TemplateNode[] {
  if (!RAW_TEXT_CONTENT_TAGS.has(String(tag || "").toLowerCase())) {
    return children;
  }
  if (!children.every((child) => child.type === "text" || child.type === "interpolation")) {
    return children;
  }
  const content = children.filter((child) => child.type === "interpolation" || child.value.trim() !== "");
  const bindingCount = content.filter((child) => child.type === "interpolation").length;
  if (bindingCount === 0 || content.length === 1) {
    return children;
  }
  const locals = new Set<string>();
  const code: string[] = [];
  const original: string[] = [];
  for (const child of content) {
    if (child.type === "text") {
      code.push(JSON.stringify(child.value));
      original.push(child.value);
      continue;
    }
    const registered = state.expressions.find((entry) => entry.id === child.expression);
    for (const name of registered?.locals ?? []) {
      locals.add(name);
    }
    // The registered expression is a function, so the fold composes its source rather than its id: the new
    // expression has to be self-contained for the same scope the parts read. Each part goes through the renderer's
    // own stringifyValue, so a value renders the same whether it took the folded path or the single-binding path:
    // an absent field is "" in both, not "undefined" here and "" there.
    code.push(`__rx_text((${registered?.transformed ?? "undefined"}))`);
    original.push(registered?.original ?? "");
  }
  return [{
    type: "interpolation",
    expression: registerRawTemplateExpression(code.join(" + "), original.join(" + "), [...locals], state, true),
    bindingId: nextBindingId(state),
  }];
}

function compileTemplateNode(
  node: TemplateChildNode,
  state: CompileTemplateState,
  options: CompileTemplateNodeOptions = {},
): TemplateNode | null {
  if (node.type === NodeTypes.TEXT) {
    return {
      type: "text",
      value: node.content
    };
  }

  if (node.type === NodeTypes.INTERPOLATION) {
    return {
      type: "interpolation",
      expression: registerTemplateExpression(expressionContent(node.content), state.templateRefBindings, state.file, node, state, true),
      bindingId: nextBindingId(state)
    };
  }

  if (node.type !== NodeTypes.ELEMENT) {
    return null;
  }

  // Find v-for to track locals for children
  const forProp = node.props.find((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === "for") as DirectiveNode | undefined;
  let addedLocals = 0;
  if (forProp) {
    const expression = expressionContent(forProp.exp);
    if (expression) {
      const parsedFor = parseForExpression(expression, state.file, forProp, state);
      state.activeLocals.push(parsedFor.value);
      state.allLocals.add(parsedFor.value);
      addedLocals++;
      if (parsedFor.index) {
        state.activeLocals.push(parsedFor.index);
        state.allLocals.add(parsedFor.index);
        addedLocals++;
      }
    }
  }

  // Find slot props to track locals for children
  const slotProp = node.props.find((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === "slot") as DirectiveNode | undefined;
  if (slotProp) {
    const expression = expressionContent(slotProp.exp);
    if (expression) {
      const slotLocals = parseBindingNames(expression);
      for (const local of slotLocals) {
        state.activeLocals.push(local);
        state.allLocals.add(local);
        addedLocals++;
      }
    }
  }

  const attrs: TemplateAttribute[] = [];
  const events: TemplateEvent[] = [];
  const hasHtmlDirective = node.props.some((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === "html");
  warnBindingInScriptOrStyle(node.tag, node.children, state.file);
  const children = compileTemplateChildren(node.children, state);
  const element: ElementTemplateNode = {
    type: "element",
    tag: node.tag,
    attrs,
    events,
    children: hasHtmlDirective ? children : foldRawTextChildren(node.tag, children, state)
  };

  // A native element with a static class and a :class gets one class attribute, like Vue. The static classes
  // go first in a class array, which the renderers already join, and the static attribute is not emitted.
  const hasBoundClass = node.props.some((prop) => prop.type === NodeTypes.DIRECTIVE && prop.name === "bind" && expressionContent(prop.arg) === "class");
  const staticClassValue = staticAttributeValue(node.props, "class")?.trim() ?? "";
  const mergeStaticClass = hasBoundClass && !isComponentTagName(node.tag);

  for (const prop of node.props) {
    if (prop.type === NodeTypes.ATTRIBUTE) {
      if (prop.name === "class" && mergeStaticClass) {
        continue;
      }
      if (prop.name === "ref" && prop.value?.content) {
        const refName = prop.value.content.trim();
        if (refName) {
          state.templateRefs.add(refName);
          element.ref = refName;
        }
      }
      attrs.push({
        kind: "static",
        name: prop.name,
        value: prop.value?.content ?? ""
      });
      continue;
    }

    if (prop.type !== NodeTypes.DIRECTIVE) {
      continue;
    }

    if (prop.name === "slot") {
      element.slot = compileSlotProvider(prop, state);
      continue;
    }

    if (prop.name === "bind") {
      const arg = expressionContent(prop.arg);
      const expression = expressionContent(prop.exp);
      if (!arg || !expression) {
        throw new ResuxCompileError("Dynamic bindings need an argument and expression.", locationFromVueNode(state.file, prop));
      }
      if (arg === "ref") {
        const trimmed = expression.trim();
        const quotedMatch = /^(['"`])([\s\S]*)\1$/.exec(trimmed);
        const staticRefName = quotedMatch
          ? quotedMatch[2].trim()
          : (/^[A-Za-z_$][\w$]*$/.test(trimmed) ? trimmed : "");
        if (staticRefName) {
          state.templateRefs.add(staticRefName);
          element.ref = staticRefName;
        }
      }
      const boundExpression = mergeStaticClass && staticClassValue !== "" && arg === "class" ? `[${JSON.stringify(staticClassValue)}, (${expression})]` : expression;
      attrs.push({
        kind: "dynamic",
        name: arg,
        value: registerTemplateExpression(boundExpression, state.templateRefBindings, state.file, prop, state, true),
        bindingId: nextBindingId(state)
      });
      continue;
    }

    if (prop.name === "on") {
      const arg = expressionContent(prop.arg);
      const expression = expressionContent(prop.exp);
      const modifiers = normalizeEventModifiers(prop.modifiers ?? [], state.file, prop);
      if (!arg || !expression) {
        throw new ResuxCompileError("Events need an argument and expression.", locationFromVueNode(state.file, prop));
      }
      const isSimpleIdentifier = /^[A-Za-z_$][\w$]*$/.test(expression);
      if (isSimpleIdentifier && state.activeLocals.includes(expression)) {
        throw new ResuxCompileError(
          `Direct template-local event handler "${expression}" cannot be resumed because template locals are serialized by value. Call a top-level handler with serializable local data instead.`,
          locationFromVueNode(state.file, prop),
        );
      }
      const usesInlineHandler = !isSimpleIdentifier;
      const inlineHandler = usesInlineHandler
        ? createInlineEventHandler(expression, state, prop)
        : null;
      const handler = inlineHandler?.name ?? expression;
      const event: TemplateEvent = {
        name: arg,
        handler,
        modifiers,
        ...(inlineHandler?.locals.length ? { locals: inlineHandler.locals } : {}),
        ...(isComponentTagName(node.tag) && NATIVE_FALLTHROUGH_EVENTS.has(arg) ? { native: true } : {})
      };
      events.push(event);
      state.handlers.push(event);
      continue;
    }

    if (prop.name === "if") {
      if (options.ifExpressionOverride) {
        continue;
      }
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-if needs an expression.", locationFromVueNode(state.file, prop));
      }
      // A v-if condition is transformed by compileTemplateChildren and arrives here as ifExpressionOverride, which skips
      // this branch. The plain registration stays for any other caller and matches the chain's read: a condition is a
      // value read, so a local the compiler cannot classify unwraps here the same way it does in the chain.
      element.if = {
        expression: registerTemplateExpression(expression, state.templateRefBindings, state.file, prop, state, true),
        blockId: nextBindingId(state)
      };
      continue;
    }

    if (prop.name === "else-if" || prop.name === "else") {
      if (options.ifExpressionOverride) {
        continue;
      }
      throw new ResuxCompileError(
        `v-${prop.name} must follow a sibling with v-if or v-else-if.`,
        locationFromVueNode(state.file, prop),
      );
    }

    if (prop.name === "for") {
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-for needs an expression.", locationFromVueNode(state.file, prop));
      }
      element.for = parseForExpression(expression, state.file, prop, state);
      element.for.source = registerTemplateExpression(element.for.source, state.templateRefBindings, state.file, prop, state, true);
      continue;
    }

    if (prop.name === "show") {
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-show needs an expression.", locationFromVueNode(state.file, prop));
      }
      // The negated form is built here, so the bare read has to be unwrapped before the `!` is added: `!unref(x)`, not
      // `unref(!x)`.
      const shown = transformTemplateExpressionCode(expression, state.templateRefBindings, state.file, prop, state.refPropertyBindings, { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true });
      attrs.push({
        kind: "dynamic",
        name: "hidden",
        value: registerRawTemplateExpression(`!(${shown.transformed})`, expression, shown.identifiers, state),
        bindingId: nextBindingId(state)
      });
      continue;
    }

    if (prop.name === "text") {
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-text needs an expression.", locationFromVueNode(state.file, prop));
      }
      element.children = [{
        type: "interpolation",
        expression: registerTemplateExpression(expression, state.templateRefBindings, state.file, prop, state, true),
        bindingId: nextBindingId(state)
      }];
      continue;
    }

    if (prop.name === "html") {
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-html needs an expression.", locationFromVueNode(state.file, prop));
      }
      element.html = {
        expression: registerTemplateExpression(expression, state.templateRefBindings, state.file, prop, state, true),
        bindingId: nextBindingId(state)
      };
      element.children = [];
      continue;
    }

    if (prop.name === "model") {
      const expression = expressionContent(prop.exp);
      if (!expression) {
        throw new ResuxCompileError("v-model needs an expression.", locationFromVueNode(state.file, prop));
      }
      if (!isAssignableExpression(expression)) {
        throw new ResuxCompileError("v-model needs an assignable expression like \"message.value\".", locationFromVueNode(state.file, prop));
      }
      const assignmentRoot = assignableExpressionRoot(expression);
      if (assignmentRoot && state.activeLocals.includes(assignmentRoot)) {
        throw new ResuxCompileError(
          `v-model cannot assign through template-local binding "${assignmentRoot}" because resumed event locals are serialized by value. Bind v-model to resumable component state instead.`,
          locationFromVueNode(state.file, prop),
        );
      }
      const model = createModelBinding(node.tag, node.props, expression, state, prop);
      attrs.push({
        kind: "dynamic",
        name: model.attribute,
        // The read text is already transformed, so it is registered as written. The second argument stays the authored
        // expression: `original` is what the author typed, and everything that reads it - a diagnostic, a source map, an
        // error message, a test looking the entry up - assumes that.
        value: registerRawTemplateExpression(model.value, expression, model.valueIdentifiers, state),
        bindingId: nextBindingId(state)
      });
      const event: TemplateEvent = {
        name: model.event,
        handler: model.handler,
        modifiers: [],
        ...(model.locals.length > 0 ? { locals: model.locals } : {})
      };
      events.push(event);
      state.handlers.push(event);
      continue;
    }

    const argSuffix = prop.arg ? `:${expressionContent(prop.arg)}` : "";
    const name = `v-${prop.name}${argSuffix}`;
    const expression = expressionContent(prop.exp);
    if (expression) {
      attrs.push({
        kind: "dynamic",
        name,
        value: registerTemplateExpression(expression, state.templateRefBindings, state.file, prop, state),
        bindingId: nextBindingId(state)
      });
    } else {
      attrs.push({
        kind: "static",
        name,
        value: ""
      });
    }
    continue;
  }

  if (options.ifExpressionOverride) {
    // options.ifExpressionOverride is already transformed by the caller, so it must not be transformed twice:
    // passing the async-data set here would turn request.pending.value into request.pending.value.value.
    const conditionalExpression = transformTemplateExpressionCode(
      options.ifExpressionOverride,
      state.templateRefBindings,
      state.file,
      node,
      state.refPropertyBindings,
      { locals: state.allLocals, plainValues: state.plainValues }
    );
    element.if = {
      expression: registerRawTemplateExpression(
        conditionalExpression.transformed,
        options.ifExpressionOverride,
        conditionalExpression.identifiers,
        state,
      ),
      blockId: nextBindingId(state),
    };
  }

  // <component :is="name"> is a block: when the name changes, the runtime re-renders the wrapper
  // with the newly resolved component. A static is="Name" never changes and needs no block.
  if (node.tag === "component" && !element.if && !element.for) {
    const dynamicIs = node.props.find((prop) => (
      prop.type === NodeTypes.DIRECTIVE
      && prop.name === "bind"
      && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION
      && prop.arg.content === "is"
    )) as DirectiveNode | undefined;
    if (dynamicIs) {
      element.if = {
        expression: registerTemplateExpression("true", state.templateRefBindings, state.file, dynamicIs, state),
        blockId: nextBindingId(state)
      };
    }
  }

  // A <slot> with bound props (or a bound name) is a block too: when the child re-renders, the runtime
  // asks the parent for the slot content again with the new props, so a scoped slot outside any v-if or
  // v-for stays current. A slot with only static attributes never changes and needs no block.
  if (node.tag === "slot" && !element.if && !element.for) {
    const dynamicSlot = node.props.find((prop) => (
      prop.type === NodeTypes.DIRECTIVE
      && prop.name === "bind"
    )) as DirectiveNode | undefined;
    if (dynamicSlot) {
      element.if = {
        expression: registerTemplateExpression("true", state.templateRefBindings, state.file, dynamicSlot, state),
        blockId: nextBindingId(state)
      };
    }
  }

  validateStaticMediaAttributes(node.tag, attrs, state.file, node);
  warnOnNamelessIcon(node.tag, attrs, state.file, node);

  if (UNSUPPORTED_VUE_BUILTINS.has(node.tag)) {
    throw new ResuxCompileError(
      `[resux] <${node.tag}> is a Vue built-in that Resux does not implement: the runtime has no cache, no fallback `
      + `slot and no boundary for it, so the page would build and then answer 500 "Unknown component <${node.tag}>" at `
      + `request time. Put <${node.tag}> inside a Vue island, where it is Vue's own built-in, or write what you need `
      + `with resumable markup.`,
      locationFromVueNode(state.file, node),
    );
  }

  if (isComponentTagName(node.tag)) {
    assignComponentSlots(element, state);
  }

  if (addedLocals > 0) {
    state.activeLocals.splice(state.activeLocals.length - addedLocals, addedLocals);
  }

  if (isIconComponentTag(element.tag, compileIconsConfig?.component)) {
    attachCompiledIcon(element, state.file);
  }

  return element;
}

// Slots provided to a component: <template #name="props">, <template v-slot:name="props"> and
// <template rx-slot:name="props"> become element.slots[name]; everything else is the default slot.
// A v-slot on the component tag itself is the default slot with props.
function compileSlotProvider(prop: DirectiveNode, state: CompileTemplateState): SlotProvider {
  const arg = prop.arg;
  if (arg && !(arg.type === NodeTypes.SIMPLE_EXPRESSION && arg.isStatic)) {
    throw new ResuxCompileError("Dynamic slot names (v-slot:[name]) are not supported. Use a static slot name.", locationFromVueNode(state.file, prop));
  }
  const name = arg ? expressionContent(arg).trim() : "default";
  const expression = expressionContent(prop.exp).trim();
  if (!expression) {
    return { name };
  }
  const source = `const ${expression} = null;`;
  const sf = ts.createSourceFile("slot-params.ts", source, ts.ScriptTarget.Latest, true);
  const stmt = sf.statements[0];
  const decl = stmt && ts.isVariableStatement(stmt) ? stmt.declarationList.declarations[0] : undefined;
  const unsupported = () => new ResuxCompileError(
    `Slot params "${expression}" are not supported. Use a name (v-slot:${name}="props") or simple destructuring (v-slot:${name}="{ a, b: c }") without defaults, nesting or rest.`,
    locationFromVueNode(state.file, prop),
  );
  if (!decl || sf.statements.length !== 1) {
    throw unsupported();
  }
  if (ts.isIdentifier(decl.name)) {
    return { name, param: { kind: "ident", name: decl.name.text } };
  }
  if (!ts.isObjectBindingPattern(decl.name)) {
    throw unsupported();
  }
  const pairs: { key: string; local: string }[] = [];
  for (const element of decl.name.elements) {
    if (element.dotDotDotToken || element.initializer || !ts.isIdentifier(element.name)) {
      throw unsupported();
    }
    const key = element.propertyName
      ? (ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName) ? element.propertyName.text : "")
      : element.name.text;
    if (!key) {
      throw unsupported();
    }
    pairs.push({ key, local: element.name.text });
  }
  return { name, param: { kind: "pairs", pairs } };
}

// Built-in tags render their own children (links, images, teleports, layouts), so they keep them as plain children.
const BUILT_IN_CHILDREN_TAGS = new Set([
  "ResuxPage", "ResuxLayout", "ResuxLink", "NuxtLink", "RouterLink", "ResuxImg", "NuxtImg", "NuxtImage",
  "ResuxPicture", "NuxtPicture", "ResuxVideo", "ResuxIcon", "Icon", "NuxtIcon", "ClientEnhance",
  "ResuxClientEnhance", "ResuxLoadingIndicator", "VueIsland", "Teleport",
  "Transition", "TransitionGroup"
]);

// Vue built-ins Resux has no implementation behind. A page that uses one builds today and then answers 500
// "Unknown component <KeepAlive>" at request time, so the compiler refuses it where the author can see it.
const UNSUPPORTED_VUE_BUILTINS = new Set(["KeepAlive", "Suspense"]);

// A literal media prop is checked while the page compiles, so a page that asks for something the runtime can never
// honour fails the build instead of shipping an image or video that quietly differs from the request.
const MEDIA_IMAGE_TAGS = new Set(["ResuxImg", "NuxtImg", "NuxtImage", "ResuxPicture", "NuxtPicture"]);
// A URL that asks the stateless image endpoint for something, which a template can write by hand instead of rendering
// through a component. It is a literal, not an identifier, so the name record cannot see it, and a request like this one
// is the same request the optimizer serves.
//
// The query is part of the marker on purpose. The bare path is written into every app's generated nitro.config.ts as a
// route rule, so matching it made every app record image use - measured: an app with no image in it at all recorded true
// and carried the optimizer. A URL that actually asks for an image always carries `?src=`, and a route rule never does.
const IMAGE_ENDPOINT_LITERAL = "/__resux/image?";
const MEDIA_VIDEO_TAGS = new Set(["ResuxVideo", "NuxtVideo"]);
const MEDIA_IMAGE_FORMATS = new Set(["avif", "gif", "jpeg", "jpg", "png", "webp"]);
const MEDIA_IMAGE_FORMATS_LABEL = "webp, avif, png, jpeg, gif";
const MEDIA_IMAGE_FITS = new Set(["cover", "contain", "fill", "inside", "outside"]);
const MEDIA_IMAGE_FITS_LABEL = "cover, contain, fill, inside, outside";
const MEDIA_IMAGE_WIDTH_RANGE = { min: 1, max: 8192 };
const MEDIA_IMAGE_QUALITY_RANGE = { min: 1, max: 100 };
const MEDIA_VIDEO_FORMATS = new Set(["mp4", "video/mp4", "webm", "video/webm"]);
const MEDIA_VIDEO_FORMATS_LABEL = "mp4, webm";
const MEDIA_VIDEO_QUALITY_RANGE = { min: 144, max: 4320 };

function mediaStaticAttributes(attrs: TemplateAttribute[]): Map<string, string> {
  const values = new Map<string, string>();
  for (const attr of attrs) {
    if (attr.kind === "static") {
      values.set(attr.name, attr.value);
    }
  }
  return values;
}

function mediaPropEntries(value: string | undefined): string[] {
  if (value === undefined) {
    return [];
  }
  return value
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
}

function validateMediaNumberAttribute(
  values: Map<string, string>,
  key: string,
  label: string,
  range: { min: number; max: number },
  fail: (message: string) => never,
  warn: (message: string) => void,
): void {
  const raw = values.get(key)?.trim();
  if (!raw) {
    return;
  }
  const numericText = /^\d+(\.\d+)?p$/i.test(raw) ? raw.slice(0, -1) : raw;
  const numeric = Number(numericText);
  if (!Number.isFinite(numeric)) {
    fail(`${label} "${raw}" is not a number.`);
  }
  if (numeric < range.min || numeric > range.max) {
    fail(`${label} ${numeric} is out of range (${range.min}-${range.max}).`);
  }
  if (!Number.isInteger(numeric)) {
    warn(`${label} ${numeric} is rounded to ${Math.round(numeric)}.`);
  }
}

function validateMediaNumberListAttribute(
  values: Map<string, string>,
  key: string,
  label: string,
  warn: (message: string) => void,
): void {
  const entries = mediaPropEntries(values.get(key));
  const dropped: string[] = [];
  const rounded: string[] = [];
  for (const entry of entries) {
    const numeric = Number(entry);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      dropped.push(entry);
      continue;
    }
    if (!Number.isInteger(numeric)) {
      rounded.push(entry);
    }
  }
  if (dropped.length) {
    warn(`${label} dropped ${dropped.join(", ")}; every entry must be a positive number.`);
  }
  if (rounded.length) {
    warn(`${label} rounded ${rounded.join(", ")}.`);
  }
}

// A ResuxIcon with no name cannot render an icon: it falls back to the placeholder glyph. That is easy to ship by
// accident, so the build says so once per source location. A name that arrives through a binding is not knowable at
// compile time, so nothing is reported for it.
const MEDIA_ICON_TAGS = new Set(["ResuxIcon", "Icon", "NuxtIcon"]);

// The icons module extends runtime config with its normalized options, so the compiler reads them back here and
// resolves a statically named <Icon> while the template model is being built. Resolving here is what makes the icon
// real markup: the runtime renderer reads `iconData` off the node, so nothing is looked up in the browser and no
// filesystem call happens at render time.
let compileIconsConfig: ResuxIconsConfig | null = null;
const warnedUnresolvedIcons = new Set<string>();

/** @internal */
export function setCompileIconsConfig(config: ResuxIconsConfig | null | undefined): void {
  compileIconsConfig = config && typeof config === "object" ? config : null;
}

function readCompileIconsConfig(config: Record<string, unknown>, appRoot: string): ResuxIconsConfig | undefined {
  // The icons module extends `runtimeConfig.public.icons`, and the config object here is the app config that holds it.
  const appRuntimeConfig = (config as { runtimeConfig?: { public?: Record<string, unknown> } }).runtimeConfig;
  const icons = appRuntimeConfig?.public?.icons ?? (config as { public?: Record<string, unknown> }).public?.icons;
  if (!icons || typeof icons !== "object") {
    return undefined;
  }
  // The build resolves icons from the app's own directory, not from wherever the compiler happened to be started.
  const resolved = { ...(icons as ResuxIconsConfig) };
  resolved.customCollectionsDir = path.resolve(appRoot, resolved.customCollectionsDir || DEFAULT_CUSTOM_COLLECTIONS_DIR);
  return resolved;
}

/** Attaches the resolved icon to a statically named <Icon>; a name that arrives through a binding is left to the runtime. */
function attachCompiledIcon(element: ElementTemplateNode, file: string): void {
  // Resolution does not need the icons config: aliases, collections and the custom directory are all optional, and a
  // name that only the static registry knows resolves without one. The early return that used to sit here is why an
  // app with no icons config shipped placeholder circles in a green build: the apps most likely to name an icon that
  // does not exist are the ones that never configured a collection, and they were the only ones told nothing.
  const iconsConfig = compileIconsConfig ?? undefined;
  const hasDynamicName = element.attrs.some(
    (attr) => attr.kind === "dynamic" && (attr.name === "name" || attr.name === "icon"),
  );
  if (hasDynamicName) {
    return;
  }
  const nameAttr = element.attrs.find(
    (attr) => attr.kind === "static" && (attr.name === "name" || attr.name === "icon") && attr.value.trim(),
  );
  if (!nameAttr) {
    return;
  }
  const name = nameAttr.value.trim();
  const data = resolveIconSync(name, iconsConfig);
  if (data) {
    element.iconData = data;
    return;
  }
  // A page of placeholder circles and a green build is the worst outcome, so an icon that cannot be resolved says so.
  const key = `${file}:${name}`;
  if (warnedUnresolvedIcons.has(key)) {
    return;
  }
  warnedUnresolvedIcons.add(key);
  if (typeof console !== "undefined" && typeof console.warn === "function") {
    const dir = iconsConfig?.customCollectionsDir || "./assets/icons";
    console.warn(
      `[resux] Warning: icon "${name}" could not be resolved, so <${element.tag}> renders the placeholder icon (${file}). Install the collection package (@iconify-json/<collection>) or add the SVG under ${dir}.`,
    );
  }
}
const warnedIconLocations = new Set<string>();

/**
 * The literal image transforms one build records, and the image tags it could not read.
 *
 * `imageTransforms` was written into the build manifest as an empty array, so `resux inspect images` answered nothing
 * about an app's transforms. It is filled from the one place the compiler meets a transform as data rather than as
 * text: the static attributes of an image tag, which it already validates and already has the file and line for.
 *
 * What it cannot see is counted rather than left to be assumed. A transform prop written as a binding is a value the
 * compiler does not evaluate, and `useResuxImage` options are computed at run time in a script it does not interpret.
 * Both are reported beside the list, so an empty list reads as "no literal transform in a template" instead of "no
 * transforms" - the difference between a fact and a silence.
 *
 * The collector is per build and resets at the start of `buildProject`: module-level state that survives a build is how
 * a dev server ends up reporting the transforms of a page that no longer exists.
 */
interface RecordedImageTransform {
  tag: string;
  file: string;
  line: number;
  props: Record<string, string>;
}

const imageTransformCollector: { transforms: RecordedImageTransform[]; dynamicTags: number } = {
  transforms: [],
  dynamicTags: 0,
};

function resetImageTransformCollector(): void {
  imageTransformCollector.transforms = [];
  imageTransformCollector.dynamicTags = 0;
}

/**
 * How many `useResuxImage(` call sites this build compiled. Their options are computed at run time - a size from a
 * variable, a format from a condition - so the build cannot state them; it can only say how many places it did not read.
 * Counted from the compiled module text rather than from the file on disk, so the number covers exactly the modules this
 * build produced, and a component the build did not compile is not counted in either direction.
 */
function countComputedImageOptions(components: Array<CompiledComponent | undefined>): number {
  let count = 0;
  for (const component of components) {
    if (!component) {
      continue;
    }
    const matches = component.serverSource.match(/useResuxImage\s*\(/g);
    if (matches) {
      count += matches.length;
    }
  }
  return count;
}

// The props that change what the image endpoint does with a source. `src` is here because a tag with a literal source
// asks the endpoint for something even when it names no size, and the record is about what the build can see of that
// request. `mode` is the older spelling of `fit`, and both are read by the runtime.
const IMAGE_TRANSFORM_PROPS = ["src", "width", "height", "quality", "format", "formats", "fit", "mode", "densities", "widths"] as const;
const IMAGE_TRANSFORM_PROP_SET = new Set<string>(IMAGE_TRANSFORM_PROPS);

function warnOnNamelessIcon(
  tag: string,
  attrs: TemplateAttribute[],
  file: string,
  node: unknown,
): void {
  if (!isIconComponentTag(tag, compileIconsConfig?.component)) {
    return;
  }
  const hasStaticName = attrs.some(
    (attr) => attr.kind === "static" && (attr.name === "name" || attr.name === "icon") && attr.value.trim(),
  );
  const hasDynamicName = attrs.some(
    (attr) =>
      (attr.kind === "dynamic" && (attr.name === "name" || attr.name === "icon"))
      || attr.name === "v-bind"
      || attr.name.startsWith("v-bind:"),
  );
  if (hasStaticName || hasDynamicName) {
    return;
  }
  const location = locationFromVueNode(file, node as never);
  const key = `${file}:${location?.line ?? 0}:${location?.column ?? 0}`;
  if (warnedIconLocations.has(key)) {
    return;
  }
  warnedIconLocations.add(key);
  if (typeof console !== "undefined" && typeof console.warn === "function") {
    console.warn(
      `[resux] Warning: <${tag}> has no "name", so it renders the placeholder icon (${file}). `
      + `Add one, as in <${tag} name="lucide:check" />, or pass it through a binding such as :name="iconName".`,
    );
  }
}

function validateStaticMediaAttributes(
  tag: string,
  attrs: TemplateAttribute[],
  file: string,
  node: unknown,
): void {
  const isImage = MEDIA_IMAGE_TAGS.has(tag);
  const isVideo = MEDIA_VIDEO_TAGS.has(tag);
  if (!isImage && !isVideo) {
    return;
  }
  const values = mediaStaticAttributes(attrs);
  const fail = (message: string): never => {
    throw new ResuxCompileError(`[resux] ${message}`, locationFromVueNode(file, node as never));
  };
  const warn = (message: string): void => {
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(`[resux] Warning: ${message} (${file})`);
    }
  };
  if (isImage) {
    recordImageTransform(tag, values, attrs, file, node);
  }

  const formats = mediaPropEntries(values.get("formats"));
  const singleFormat = mediaPropEntries(values.get("format"));
  if (isImage) {
    for (const entry of [...singleFormat, ...formats]) {
      if (!MEDIA_IMAGE_FORMATS.has(entry)) {
        fail(`Unsupported image format "${entry}". Available formats: ${MEDIA_IMAGE_FORMATS_LABEL}.`);
      }
    }
    if (singleFormat.length && formats.length) {
      const missing = singleFormat.filter((entry) => !formats.includes(entry));
      if (missing.length) {
        fail(
          `Conflicting formats: format="${values.get("format")}" and formats="${values.get("formats")}". Put every format in one prop.`,
        );
      }
    }
    const fit = values.get("fit")?.trim().toLowerCase() ?? values.get("mode")?.trim().toLowerCase();
    if (fit && !MEDIA_IMAGE_FITS.has(fit)) {
      fail(`Unsupported fit "${fit}". Available fits: ${MEDIA_IMAGE_FITS_LABEL}.`);
    }
    validateMediaNumberAttribute(values, "width", "Image width", MEDIA_IMAGE_WIDTH_RANGE, fail, warn);
    validateMediaNumberAttribute(values, "height", "Image height", MEDIA_IMAGE_WIDTH_RANGE, fail, warn);
    validateMediaNumberAttribute(values, "quality", "Image quality", MEDIA_IMAGE_QUALITY_RANGE, fail, warn);
    validateMediaNumberListAttribute(values, "densities", "Image densities", warn);
    validateMediaNumberListAttribute(values, "widths", "Image widths", warn);
    return;
  }

  for (const entry of [...singleFormat, ...formats]) {
    if (!MEDIA_VIDEO_FORMATS.has(entry)) {
      fail(`Unsupported video format "${entry}". Available formats: ${MEDIA_VIDEO_FORMATS_LABEL}.`);
    }
  }
  validateMediaNumberAttribute(values, "quality", "Video quality", MEDIA_VIDEO_QUALITY_RANGE, fail, warn);
  validateMediaNumberListAttribute(values, "qualities", "Video qualities", warn);
}

/**
 * Records one image tag's literal transform, and counts the tag as unread when a prop it would have carried is written
 * as a binding. A tag whose props are all literal is a transform the manifest states; a tag with one bound transform
 * prop is a transform the manifest can only count.
 */
function recordImageTransform(
  tag: string,
  values: Map<string, string>,
  attrs: TemplateAttribute[],
  file: string,
  node: unknown,
): void {
  const props: Record<string, string> = {};
  for (const key of IMAGE_TRANSFORM_PROPS) {
    const value = values.get(key)?.trim();
    if (value) {
      props[key] = value;
    }
  }
  const location = locationFromVueNode(file, node as never);
  imageTransformCollector.transforms.push({ tag, file, line: location?.line ?? 0, props });
  if (hasBoundTransformProp(attrs)) {
    imageTransformCollector.dynamicTags += 1;
  }
}

/**
 * Whether an image tag carries a transform prop the build cannot read. A binding on `alt` or `class` is not one, and
 * counting it would make the unread number say something the build never had trouble with; an object bind is, because
 * it can carry any prop without naming one.
 */
function hasBoundTransformProp(attrs: TemplateAttribute[]): boolean {
  return attrs.some((attr) => {
    if (attr.name === "v-bind") {
      return true;
    }
    const bound = attr.kind === "dynamic" || attr.name.startsWith("v-bind:");
    if (!bound) {
      return false;
    }
    const name = attr.name.startsWith("v-bind:") ? attr.name.slice("v-bind:".length) : attr.name;
    return IMAGE_TRANSFORM_PROP_SET.has(name);
  });
}

function isComponentTagName(tag: string): boolean {
  return (/^[A-Z]/.test(tag) && !BUILT_IN_CHILDREN_TAGS.has(tag)) || tag === "component";
}

// DOM events written on a component tag (<Child @click="go" />) fall through to the child's root element,
// like Vue does for listeners the child does not declare as emits. Other names are component events only.
const NATIVE_FALLTHROUGH_EVENTS = new Set([
  "click", "dblclick", "contextmenu", "auxclick", "mousedown", "mouseup", "mouseenter", "mouseleave", "mouseover", "mouseout", "mousemove",
  "pointerdown", "pointerup", "pointerenter", "pointerleave", "pointermove", "pointercancel",
  "keydown", "keyup", "keypress", "focus", "blur", "focusin", "focusout", "input", "change", "submit", "reset",
  "touchstart", "touchend", "touchmove", "touchcancel", "wheel", "scroll", "dragstart", "dragend", "dragover", "drop"
]);

function assignComponentSlots(element: ElementTemplateNode, state: CompileTemplateState): void {
  const slots: Record<string, SlotDefinition> = Object.create(null) as Record<string, SlotDefinition>;
  const rest: TemplateNode[] = [];
  const provide = (name: string, definition: SlotDefinition) => {
    if (Object.hasOwn(slots, name)) {
      throw new ResuxCompileError(`Slot "${name}" is provided more than once on <${element.tag}>.`, undefined);
    }
    slots[name] = definition;
  };

  if (element.slot) {
    const own = element.slot;
    delete element.slot;
    provide(own.name, { ...(own.param ? { param: own.param } : {}), children: element.children });
    element.children = [];
  } else {
    for (const child of element.children) {
      if (child.type === "element" && child.tag === "template" && child.slot) {
        provide(child.slot.name, { ...(child.slot.param ? { param: child.slot.param } : {}), children: child.children });
      } else {
        rest.push(child);
      }
    }
    if (rest.some((child) => child.type !== "text" || child.value.trim().length > 0)) {
      provide("default", { children: rest });
    }
    if (Object.keys(slots).length === 0) {
      return;
    }
    element.children = [];
  }

  element.slots = slots;
  element.slotsId = nextBindingId(state);
  const identifiers = new Set<string>();
  const byId = new Map(state.expressions.map((entry) => [entry.id, entry]));
  const addExpression = (id: string | undefined) => {
    const entry = id ? byId.get(id) : undefined;
    if (entry) for (const identifier of entry.locals) identifiers.add(identifier);
  };
  const walk = (nodes: TemplateNode[]) => {
    for (const node of nodes) {
      if (node.type === "interpolation") {
        addExpression(node.expression);
        continue;
      }
      if (node.type !== "element") continue;
      for (const attr of node.attrs) if (attr.kind === "dynamic") addExpression(attr.value);
      for (const event of node.events) for (const local of event.locals ?? []) identifiers.add(local);
      addExpression(node.if?.expression);
      addExpression(node.for?.source);
      addExpression(node.html?.expression);
      walk(node.children);
      for (const nested of Object.values(node.slots ?? {})) walk(nested.children);
      if (node.slotLocals) for (const local of node.slotLocals) identifiers.add(local);
    }
  };
  for (const definition of Object.values(slots)) {
    walk(definition.children);
  }
  const own = new Set<string>();
  for (const definition of Object.values(slots)) {
    if (definition.param?.kind === "ident") own.add(definition.param.name);
    if (definition.param?.kind === "pairs") for (const pair of definition.param.pairs) own.add(pair.local);
  }
  element.slotLocals = selectReferencedActiveLocals(state.activeLocals, [...identifiers].filter((name) => !own.has(name)));
}

function selectReferencedActiveLocals(activeLocals: string[], identifiers: string[]): string[] {
  const referenced = new Set(identifiers);
  const seen = new Set<string>();
  const selected: string[] = [];
  for (let index = activeLocals.length - 1; index >= 0; index -= 1) {
    const local = activeLocals[index];
    if (!referenced.has(local) || seen.has(local)) continue;
    seen.add(local);
    selected.unshift(local);
  }
  return selected;
}

function createInlineEventHandler(
  expression: string,
  state: CompileTemplateState,
  node?: VueCompilerNode
): { name: string; locals: string[] } {
  const name = nextInlineHandlerName(state);
  const transformed = transformTemplateExpressionCode(
    expression,
    state.templateRefBindings,
    state.file,
    node ?? ({} as any),
    state.refPropertyBindings,
    { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true }
  );
  const capturedLocals = selectReferencedActiveLocals(state.activeLocals, transformed.identifiers);
  const localBindings = capturedLocals
    .map((local) => `const ${local} = __rx_event_locals[${JSON.stringify(local)}];`)
    .join("\n");
  state.inlineHandlers.push({
    name,
    // The expression is returned rather than run as a statement: a handler that
    // calls an async function (`@click="pick('bowl')"`) must hand its promise back
    // to the delegated dispatcher, which awaits the handler and only then renders
    // patches. Dropping the promise rendered the state from before the await, so
    // the write after it reached the DOM on the next interaction instead.
    //
    // An expression that evaluates to a function (`@click="() => pick('bowl')"`) is
    // called with the event, the way a directly bound listener would call it.
    source: `function ${name}($event, __rx_event_locals = {}) {\n${localBindings}${localBindings ? "\n" : ""}const __rx_handler_value = (${transformed.transformed});\nreturn typeof __rx_handler_value === "function" ? __rx_handler_value($event) : __rx_handler_value;\n}`,
    locals: capturedLocals
  });
  return { name, locals: capturedLocals };
}

function createModelBinding(
  tag: string,
  props: Array<AttributeNode | DirectiveNode>,
  expression: string,
  state: CompileTemplateState,
  node?: VueCompilerNode
): { attribute: string; value: string; valueIdentifiers: string[]; event: string; handler: string; locals: string[] } {
  const normalizedTag = tag.toLowerCase();
  const inputType = normalizedTag === "input" ? staticAttributeValue(props, "type")?.toLowerCase() : undefined;
  const isCheckbox = inputType === "checkbox";
  const isRadio = inputType === "radio";
  const handler = nextInlineHandlerName(state);
  const target = "$event.target";
  // The write side must be transformed exactly like the read side: a ref bound as `form` has to be written
  // through `form.value.name`, and a bare ref through `name.value`. Building the target from the raw text put
  // the assignment on the ref object itself, so the input snapped back and the model never changed.
  const transformedExpression = transformTemplateExpressionCode(
    expression,
    state.templateRefBindings,
    state.file,
    node ?? ({} as any),
    state.refPropertyBindings,
    // This transform produces an assignment target, not a read, and the two differ: a bare target has to stay bare
    // (`title`, which the `isRef` branch below writes through `title.value`) while the root of a member target is
    // unwrapped (`unref(form).name`, which writes the property of the object the ref holds). Passing `unwrapReads` here
    // wrapped the bare target too, and the page wrote to `unref(title)`, which is an assignment to a call result and
    // reaches nothing - a real browser said so after every compile-level test was green.
    { locals: state.allLocals, plainValues: state.plainValues, writeTarget: true }
  );
  const assignmentExpression = transformedExpression.transformed;
  const identifiers = transformedExpression.identifiers.slice();
  // The identifiers the read text names. It starts as the read transform's own and grows with the `:value` expression,
  // which the read text quotes for a checkbox and a radio: registering the read with only the first set left the alias a
  // `:value` reads (`v-for="n in items"` with `:value="n"`) unbound in the generated function, which threw while the
  // runtime collected the element's attributes and took the whole page down.
  const readIdentifiers: string[] = [];
  // The value a checkbox or radio stands for: its static value attribute, its :value expression, or "on" like the browser.
  let optionValue = JSON.stringify(staticAttributeValue(props, "value") ?? "on");
  let optionValueTemplate = optionValue;
  if (isCheckbox || isRadio) {
    const boundValue = props.find((prop): prop is DirectiveNode => prop.type === NodeTypes.DIRECTIVE && prop.name === "bind" && expressionContent(prop.arg) === "value");
    const boundExpression = boundValue ? expressionContent(boundValue.exp) : "";
    if (boundExpression) {
      const transformedValue = transformTemplateExpressionCode(boundExpression, state.templateRefBindings, state.file, node ?? ({} as any), state.refPropertyBindings, { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true });
      optionValue = `(${transformedValue.transformed})`;
      // The read text quotes this expression too, so it has to be transformed here rather than by a second pass over the
      // whole read: that pass is what used to rewrite the entry's `original`.
      optionValueTemplate = `(${transformedValue.transformed})`;
      identifiers.push(...transformedValue.identifiers);
      readIdentifiers.push(...transformedValue.identifiers);
    }
  }
  // The read side of the model has the same problem the interpolation does: a bare local the compiler cannot classify
  // may be a ref a composable returned, and reading it raw puts the ref object on the element (`value="[object Object]"`).
  // `unwrapReads` is the same switch the interpolation uses, so the composable form reads through `unref`, a classified
  // ref still reads through `.value`, and a plain value is untouched.
  const refAwareModelTarget = isUnclassifiedModelTarget(expression, state);
  // The read side is the same expression the write side targets: `assignmentExpression` has already been through the
  // template transform, so a classified ref reads `tags.value` and a member reads `form.value.name`. Reading the raw
  // text here instead made `Array.isArray(tags)` false for a ref, so a checkbox took the boolean branch and overwrote the
  // array model. The unclassified local is the one case that needs the bare-read transform, which is what gives it
  // `unref(title)`.
  // The read side is always its own transform, never the write target: a member target's root has to unwrap for the
  // read (`unref(form).name` puts the value in the input) while a bare target's read is `unref(title)`, and neither is
  // the assignment the write side emits.
  const modelReadResult = transformTemplateExpressionCode(
    expression,
    state.templateRefBindings,
    state.file,
    node ?? ({} as any),
    state.refPropertyBindings,
    { locals: state.allLocals, plainValues: state.plainValues, unwrapReads: true }
  );
  const modelRead = modelReadResult.transformed;
  readIdentifiers.push(...modelReadResult.identifiers);
  // The write side cannot go through `unref`: a bare local the compiler cannot classify is written through `.value` when
  // it turns out to be a ref, and assigned directly when it does not. `isRef` decides that at runtime, so a plain local
  // keeps the assignment it always had, and a ref no longer gets an assignment to the const binding, which threw inside
  // the handler and left the model unchanged.
  // A `const` local can only be written through `.value`: the generated module refuses to reassign a const, so the plain
  // branch is emitted only for a `let` or `var` local, which keeps the assignment it had before.
  const reassignableModelTarget = refAwareModelTarget
    && state.mutableLocals.has(expression.trim())
    && !state.templateRefBindings.has(expression.trim())
    && !state.refPropertyBindings.has(expression.trim());
  const writeModel = (value: string): string => {
    if (!refAwareModelTarget) {
      return `${assignmentExpression} = ${value};`;
    }
    return reassignableModelTarget
      ? `if (isRef(${assignmentExpression})) {\n${assignmentExpression}.value = ${value};\n} else {\n${assignmentExpression} = ${value};\n}`
      : `if (isRef(${assignmentExpression})) {\n${assignmentExpression}.value = ${value};\n}`;
  };
  let assignment: string;
  let boundAttribute = "value";
  // The read is already transformed here, by the transform that adds `unref` and `.value`; the caller registers it as
  // written so a second pass cannot move it.
  let boundExpressionText = modelRead;
  if (isCheckbox) {
    // Like Vue: when the model holds an array, the box adds or removes its value; otherwise the model is a boolean.
    // The array is copied and assigned back, so a change is seen by everything that reads the model.
    assignment = `const __rx_model = ${modelRead};\nconst __rx_value = ${optionValue};\nconst __rx_checked = Boolean(${target} && ${target}.checked);\n`
      + `if (Array.isArray(__rx_model)) {\nconst __rx_next = __rx_model.slice();\nlet __rx_at = __rx_next.indexOf(__rx_value);\n`
      + `while (__rx_at !== -1) {\n__rx_next.splice(__rx_at, 1);\n__rx_at = __rx_next.indexOf(__rx_value);\n}\n`
      + `if (__rx_checked) {\n__rx_next.push(__rx_value);\n}\n${writeModel("__rx_next")}\n} else {\n${writeModel("__rx_checked")}\n}`;
    boundAttribute = "checked";
    boundExpressionText = `(Array.isArray(${modelRead}) ? ${modelRead}.includes(${optionValueTemplate}) : Boolean(${modelRead}))`;
  } else if (isRadio) {
    // Like Vue: the radio is checked when the model equals its value, and picking it sets the model to that value.
    assignment = writeModel(optionValue);
    boundAttribute = "checked";
    boundExpressionText = `(String(${modelRead}) === String(${optionValueTemplate}))`;
  } else {
    assignment = writeModel(`${target} ? ${target}.value : ""`);
  }
  const capturedLocals = selectReferencedActiveLocals(state.activeLocals, identifiers);
  const localBindings = capturedLocals
    .map((local) => `const ${local} = __rx_event_locals[${JSON.stringify(local)}];`)
    .join("\n");

  state.inlineHandlers.push({
    name: handler,
    source: `function ${handler}($event, __rx_event_locals = {}) {\n${localBindings}${localBindings ? "\n" : ""}${assignment}\n}`,
    locals: capturedLocals
  });

  return {
    attribute: boundAttribute,
    value: boundExpressionText,
    // The identifiers the read text actually reads, so the caller can register the read without transforming it a second
    // time: a second pass over already-transformed text is how `original` came to hold the compiler's output instead of
    // the author's expression.
    valueIdentifiers: [...new Set(readIdentifiers)],
    event: isCheckbox || isRadio || normalizedTag === "select" ? "change" : "input",
    handler,
    locals: capturedLocals
  };
}

/**
 * Whether a v-model target is a bare setup local the compiler could not classify, and so may be a ref a composable
 * returned. A classified ref already writes through `.value`, a plain value keeps the plain assignment, and a template
 * local is written by the resumed handler. Everything else is the uncertain case the runtime `isRef` check covers.
 */
function isUnclassifiedModelTarget(expression: string, state: CompileTemplateState): boolean {
  const bare = expression.trim();
  if (!/^[A-Za-z_$][\w$]*$/.test(bare)) {
    return false;
  }
  if (["undefined", "NaN", "Infinity", "arguments", "this", "true", "false", "null"].includes(bare)) {
    return false;
  }
  return !state.templateRefBindings.has(bare)
    && !state.refPropertyBindings.has(bare)
    && !state.plainValues.has(bare)
    && !state.allLocals.has(bare);
}

function staticAttributeValue(props: Array<AttributeNode | DirectiveNode>, name: string): string | undefined {
  const attr = props.find((prop): prop is AttributeNode => prop.type === NodeTypes.ATTRIBUTE && prop.name === name);
  return attr?.value?.content;
}

function registerTemplateExpression(
  expression: string,
  templateRefBindings: Set<string>,
  file: string,
  node: VueCompilerNode,
  state: CompileTemplateState,
  unwrapReads = false
): string {
  const result = transformTemplateExpressionCode(expression, templateRefBindings, file, node, state.refPropertyBindings, { locals: state.allLocals, plainValues: state.plainValues, unwrapReads });
  return registerRawTemplateExpression(result.transformed, expression, result.identifiers, state);
}

function registerRawTemplateExpression(
  transformed: string,
  original: string,
  identifiers: string[],
  state: CompileTemplateState,
  foldedRawText = false
): string {
  const id = `__rx_expr_${state.expressions.length}`;
  state.expressions.push({
    id,
    original,
    transformed,
    locals: identifiers, // repurposing locals to store the free identifiers needed for the closure
    ...(foldedRawText ? { foldedRawText } : {})
  });
  return id;
}

function transformTemplateExpressionCode(
  expression: string,
  templateRefBindings: Set<string>,
  file: string,
  node: VueCompilerNode,
  refPropertyBindings: Map<string, readonly string[]> = new Map(),
  knownPlain: {
    locals?: ReadonlySet<string>;
    plainValues?: ReadonlySet<string>;
    unwrapReads?: boolean;
    /**
     * The expression is a `v-model` write target rather than a read. Its bare root is the thing being assigned, so it is
     * never wrapped - `unref(title) = value` is an assignment to a call result and writes nothing - while the base of a
     * member target is wrapped, because `unref(form).name = value` writes the property of the object the ref holds.
     */
    writeTarget?: boolean;
  } = {}
): { transformed: string; identifiers: string[] } {
  if (expression.trim() === "") {
    return { transformed: expression, identifiers: [] };
  }

  // A template expression that is one bare name, read off a setup local the compiler cannot classify. Classification is
  // by initializer name, so a ref returned by a composable prints as the ref object. `unref` is the same answer every
  // other read gets: it returns a non-ref unchanged, so a local that really is an object still prints as before. This
  // is the fast path for the commonest shape; every other shape goes through the visitor below.
  const bareName = expression.trim();
  if (
    knownPlain.unwrapReads === true
    && /^[A-Za-z_$][\w$]*$/.test(bareName)
    && !["undefined", "NaN", "Infinity", "arguments", "this", "true", "false", "null"].includes(bareName)
    && !templateRefBindings.has(bareName)
    && !refPropertyBindings.has(bareName)
    && !(knownPlain.locals?.has(bareName) ?? false)
    && !(knownPlain.plainValues?.has(bareName) ?? false)
  ) {
    return { transformed: `unref(${bareName})`, identifiers: [bareName] };
  }

  const wrapped = `(${expression})`;
  const sourceFile = ts.createSourceFile(`${file}?template-expression`, wrapped, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  if (((sourceFile as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? []).length > 0) {
    throw new ResuxCompileError("Template expression is not valid JavaScript.", locationFromVueNode(file, node));
  }

  const insertions: number[] = [];
  const wraps: { start: number; end: number; text: string }[] = [];
  const identifiers = new Set<string>();

  const visit = (current: ts.Node): void => {
    if (ts.isIdentifier(current)) {
      // A name that only appears in a type position is erased when the component
      // compiles, so the expression does not read it as a value. Emitting it as a
      // scope binding produced `let Shop = ... undefined` in the resumed scope,
      // which surfaced at render as "Shop is not defined".
      if (isInsideTypeNode(current)) {
        return;
      }
      const parent = current.parent;
      const refProperties = refPropertyBindings.get(current.text);
      const isRefPropertyRead = refProperties !== undefined
        && !isShadowedByFunctionParameter(current)
        && parent !== undefined
        && ts.isPropertyAccessExpression(parent)
        && parent.expression === current
        && refProperties.includes(parent.name.text);

      if (isRefPropertyRead) {
        // The local holds an AsyncDataResource or a UseI18nResult, which is not a ref, but its ref-valued
        // properties are: `.value` belongs after the property (`request.data.value`), not after the local. This
        // also covers `.value` itself (`request.value.value`), which shouldAutoUnwrapTemplateIdentifier
        // deliberately skips for refs.
        //
        // An expression that already reads `.value` off the property (`i18n.locale.value`, the form every
        // template needed before this rule existed) is left exactly as written: appending a second `.value`
        // reads `.value` off a string and renders nothing.
        const alreadyUnwrapped = parent.parent !== undefined
          && ts.isPropertyAccessExpression(parent.parent)
          && parent.parent.expression === parent
          && parent.parent.name.text === "value";
        const position = (parent as ts.PropertyAccessExpression).name.end - 1;
        if (!alreadyUnwrapped && position >= 0 && position <= expression.length) {
          insertions.push(position);
        }
      } else if (
        shouldAutoUnwrapTemplateIdentifier(current)
        && !isShadowedByFunctionParameter(current)
        && templateRefBindings.has(current.text)
      ) {
        // A classified ref reads through `.value`. The insertion goes after the name, so a member chain and a call on
        // the value (`count.a.b`, `count.trim()`) read the value too, not only a bare name.
        const position = current.end - 1;
        if (position >= 0 && position <= expression.length) {
          insertions.push(position);
        }
      } else if (
        knownPlain.unwrapReads === true
        && isShorthandPropertyName(current)
        && !isShadowedByFunctionParameter(current)
        && !(knownPlain.locals?.has(current.text) ?? false)
        && !(knownPlain.plainValues?.has(current.text) ?? false)
        && !refPropertyBindings.has(current.text)
        && !isInsideAssignmentTargetPattern(current)
      ) {
        // A shorthand property (`{ title }`) is the one read `unref` cannot stand in front of, so the exclusion left the
        // class half swept: `@click="pick({ title })"` still handed `pick` the ref object while `@click="pick({ a:
        // title })"` handed it the value. The rewrite spells the property out and reads the local through the same rule
        // the explicit spelling gets - `unref` for a local the compiler cannot classify, `.value` for one it can - so
        // both spellings now pass the same thing. A destructuring target (`({ title } = source)`) is not a value read and
        // keeps the shorthand it has, which is also why the form with a default (`({ title = 'x' } = source)`) is
        // untouched: that one is a binding, and it was never a value the handler received.
        const start = current.getStart(sourceFile) - 1;
        const end = current.end - 1;
        if (start >= 0 && end > start && end <= expression.length) {
          const read = templateRefBindings.has(current.text) ? `${current.text}.value` : `unref(${current.text})`;
          wraps.push({ start, end, text: `${current.text}: ${read}` });
        }
      } else if (
        (knownPlain.unwrapReads === true || knownPlain.writeTarget === true)
        && shouldAutoUnwrapTemplateIdentifier(current)
        && !isShadowedByFunctionParameter(current)
        && !templateRefBindings.has(current.text)
        && !(knownPlain.locals?.has(current.text) ?? false)
        && !(knownPlain.plainValues?.has(current.text) ?? false)
        && !refPropertyBindings.has(current.text)
        && (isBaseOfMemberRead(current) || (knownPlain.unwrapReads === true && isValueReadPosition(current)))
        && !isInsideAssignmentTargetPattern(current)
      ) {
        // A setup local the compiler cannot classify, read anywhere in the expression: as a value handed to a call or
        // compared (`pick(title)`, `title + 1`, `v-if="title"`), or as the base of a member read (`title.a`,
        // `title.a.b`, `title[0]`, `title.trim()`). Classification is by initializer name, so a ref that comes back out
        // of a composable is not in templateRefBindings, and every one of those reads hit the ref object instead of its
        // value: an interpolation printed `[object Object]`, a member read found `undefined`, and a condition tested a
        // ref that is always truthy. `unref` is already exported by both runtimes and returns a non-ref unchanged, so a
        // plain object local reads what it always did and this costs no new runtime surface and no new bytes. Measured on
        // 1.18.3 against this rule: the emitted module grows by seven bytes for each read that did not already go through
        // `unref` - a bare name and a single member read already did, so a page made only of those does not grow - the
        // runtime bytes are unchanged, and compile time is unchanged within run-to-run noise (about 3 ms on a 30 ms compile
        // of a 40-read template, with a template this rule does not touch measured in the same run as the control).
        // It reaches the expression from the setup destructure (COMPONENT_SETUP_GLOBALS), which is also why a handler body carrying
        // this expression compiles: the handler is emitted inside the setup, after that destructure.
        // The write positions keep their plain read: the target of an assignment or of a `++` is not a value read, and a
        // callee (`format(title)`) is code rather than data, so `unref` would add a call for nothing.
        const start = current.getStart(sourceFile) - 1;
        const end = current.end - 1;
        if (start >= 0 && end > start && end <= expression.length) {
          wraps.push({ start, end, text: `unref(${current.text})` });
        }
      }

      let isPropertyName = false;
      if (parent) {
        if (ts.isPropertyAccessExpression(parent) && parent.name === current) {
          isPropertyName = true;
        }
        if (ts.isPropertyAssignment(parent) && parent.name === current) {
          isPropertyName = true;
        }
      }

      // `unref` is the compiler's own call, not a name the template reads from the component: a bare read and a member
      // read both insert it. Collecting it here would shadow it with a scope lookup, and the call would throw at render
      // time, which is also what a template that writes `unref(x)` itself would hit.
      // A template can declare a local with a helper's name (`v-for="unref in items"`), and then the local is what the
      // expression means. Only a helper the template did not declare is skipped.
      const declaresHelperName = COMPILER_INJECTED_HELPERS.has(current.text) && (knownPlain.locals?.has(current.text) ?? false);
      if (!isPropertyName && !(COMPILER_INJECTED_HELPERS.has(current.text) && !declaresHelperName) && !["undefined", "NaN", "Infinity", "arguments", "this"].includes(current.text)) {
        identifiers.add(current.text);
      }
    }

    ts.forEachChild(current, visit);
  };

  visit(sourceFile);
  
  let transformed = expression;
  // Whole-span replacements first, descending, so an earlier span's offsets stay valid; then the `.value`
  // insertions, which are single points and cannot overlap a replaced span because a wrapped member is not a ref
  // binding.
  // Every edit goes in one descending pass. Spans and `.value` insertions used to be applied in two passes, and the
  // second measured its positions on the original text: a span that grew the string - a shorthand written out as
  // `title: unref(title)`, or a read wrapped in `unref(...)` - moved every position after it, so a `.value` that
  // came later landed in the wrong place and the handler the page shipped was not the one the template meant. One list,
  // sorted once, keeps every offset valid, because each edit only touches text after the edits already applied.
  const edits = [
    ...wraps,
    ...[...new Set(insertions)].map((position) => ({ start: position, end: position, text: ".value" })),
  ].sort((a, b) => b.start - a.start || b.end - a.end);
  for (const edit of edits) {
    transformed = `${transformed.slice(0, edit.start)}${edit.text}${transformed.slice(edit.end)}`;
  }
  
  return { transformed, identifiers: [...identifiers] };
}

// A type is erased when the component compiles, so a name inside one (`Shop` in
// `(shop as Shop).name` or `pick<Shop>(shop)`) is not a value the expression reads.
// The base of a member or element read (`title.a`, `title.a.b`, `title[0]`, `title.trim()`) is a value read: the member
// is read off what the local holds, so the local unwraps the same way a bare read does. Wrapping only the name keeps
// the receiver of a called member (`unref(helper).format()` still calls `format` on the helper) and the rest of the
// chain reading off the unwrapped value.
function isBaseOfMemberRead(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) {
    return false;
  }
  return (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent))
    && parent.expression === node;
}

function isInsideTypeNode(node: ts.Node): boolean {
  for (let current: ts.Node | undefined = node.parent; current; current = current.parent) {
    if (ts.isTypeNode(current)) {
      return true;
    }
  }
  return false;
}

// An identifier that is a parameter of an enclosing function (or the parameter
// declaration itself) belongs to that function, so it must not be rewritten to
// `.value` even when a template ref of the same name exists.
function isShadowedByFunctionParameter(node: ts.Identifier): boolean {
  for (let current: ts.Node | undefined = node; current; current = current.parent) {
    if (!ts.isArrowFunction(current) && !ts.isFunctionExpression(current)) {
      continue;
    }

    for (const parameter of current.parameters) {
      if (collectBindingNames(parameter.name).includes(node.text)) {
        return true;
      }
    }
  }

  return false;
}

function shouldAutoUnwrapTemplateIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) {
    return true;
  }

  if (ts.isPropertyAccessExpression(parent)) {
    if (parent.expression === node && parent.name.text === "value") {
      return false;
    }
    return parent.name !== node;
  }

  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return false;
  }

  if (ts.isShorthandPropertyAssignment(parent) || ts.isBindingElement(parent)) {
    return false;
  }

  return true;
}

const ASSIGNMENT_OPERATOR_KINDS = new Set<ts.SyntaxKind>([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.AsteriskAsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
  ts.SyntaxKind.PercentEqualsToken,
  ts.SyntaxKind.LessThanLessThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ts.SyntaxKind.AmpersandEqualsToken,
  ts.SyntaxKind.BarEqualsToken,
  ts.SyntaxKind.CaretEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

function isAssignmentOperatorKind(kind: ts.SyntaxKind): boolean {
  return ASSIGNMENT_OPERATOR_KINDS.has(kind);
}

/**
 * Whether the identifier is the name of a shorthand property (`{ title }`), the one value position where a helper call
 * cannot stand in place of the name: the property has to be spelled out (`{ title: unref(title) }`) for the read to be
 * wrapped at all.
 */
function isShorthandPropertyName(node: ts.Identifier): boolean {
  const parent = node.parent;
  return parent !== undefined && ts.isShorthandPropertyAssignment(parent) && parent.name === node;
}

/**
 * Whether the identifier sits inside a destructuring pattern - the left side of an assignment, which is not a value the
 * handler reads but a set of bindings it writes. One walk, not a list of shapes: the climb goes out through every
 * container a pattern can nest in (object literal, property value, array literal, rest element, spread assignment,
 * parentheses, assertions) until it reaches the outermost expression, and asks that expression whether it is an
 * assignment target. A rewrite inside a pattern is not a wrong value, it is a parse error: `[unref(title)] = source` and
 * `{ a: { title: unref(title) } } = source` do not build.
 *
 * The climb stops at anything that is not a pattern container, which is what keeps `pick({ a: { title } })` - an object
 * literal being built, not a pattern - on the rewrite path.
 */
function isInsideAssignmentTargetPattern(node: ts.Identifier): boolean {
  let current: ts.Node = node;
  for (;;) {
    const parent = current.parent;
    if (parent === undefined) {
      return false;
    }
    const climbs = ts.isShorthandPropertyAssignment(parent)
      || ts.isObjectLiteralExpression(parent)
      || ts.isArrayLiteralExpression(parent)
      || ts.isParenthesizedExpression(parent)
      || ts.isAsExpression(parent)
      || ts.isNonNullExpression(parent)
      || ts.isSpreadElement(parent)
      || ts.isSpreadAssignment(parent)
      || ts.isComputedPropertyName(parent)
      || (ts.isPropertyAssignment(parent) && parent.initializer === current);
    if (climbs) {
      current = parent;
      continue;
    }
    return ts.isBinaryExpression(parent)
      && parent.left === current
      && isAssignmentOperatorKind(parent.operatorToken.kind);
  }
}

/**
 * Whether an identifier is read as a value here: handed to a call, compared, returned, or put in a literal. The
 * positions that are not a value read are the ones where the name is the code rather than the data - the callee of a
 * call, a `new` or a tagged template, the target of an assignment or of a `++` - and wrapping one of those in `unref(...)`
 * is a syntax error or a different expression. The object of a member read is left to the member rule above, which owns
 * how far one member read reaches, and a shorthand property (`{ studio }`) is not a position `unref` can occupy.
 */
function isValueReadPosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) {
    return true;
  }

  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return false;
  }

  if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
    return parent.expression !== node;
  }

  if (ts.isTaggedTemplateExpression(parent)) {
    return parent.tag !== node;
  }

  if (ts.isBinaryExpression(parent) && parent.left === node && isAssignmentOperatorKind(parent.operatorToken.kind)) {
    return false;
  }

  if ((ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent))
    && (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)) {
    return false;
  }

  return !ts.isShorthandPropertyAssignment(parent);
}

function isAssignableExpression(expression: string): boolean {
  return /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*|\[[^\]]+\])*$/.test(expression.trim());
}

function assignableExpressionRoot(expression: string): string | undefined {
  return /^([A-Za-z_$][\w$]*)/.exec(expression.trim())?.[1];
}

function normalizeEventModifiers(modifiers: SimpleExpressionNode[], file: string, node: VueCompilerNode): string[] {
  const modifierNames = modifiers.map((modifier) => String(modifier.content));
  const supported = new Set([
    "prevent",
    "stop",
    "self",
    "once",
    "capture",
    "passive",
    "ctrl",
    "shift",
    "alt",
    "meta",
    "exact",
    "left",
    "middle",
    "right",
    "enter",
    "tab",
    "delete",
    "esc",
    "escape",
    "space",
    "up",
    "down",
    "left",
    "right"
  ]);
  const unsupported = modifierNames.find((modifier) => !supported.has(modifier));

  if (unsupported) {
    throw new ResuxCompileError(
      `Event modifier ".${unsupported}" is not supported in the resumability runtime yet.`,
      locationFromVueNode(file, node)
    );
  }

  return modifierNames;
}

function parseForExpression(expression: string, file: string, node: VueCompilerNode, state: CompileTemplateState) {
  const match = /^\s*(?:\(([^)]+)\)|([A-Za-z_$][\w$]*))\s+(?:in|of)\s+(.+)\s*$/.exec(expression);
  if (!match) {
    throw new ResuxCompileError("v-for must look like \"item in items\" or \"(item, index) in items\".", locationFromVueNode(file, node));
  }
  const aliases = (match[1] ?? match[2]).split(",").map((part) => part.trim()).filter(Boolean);
  if (!aliases[0] || aliases.length > 2) {
    throw new ResuxCompileError("v-for supports only value and optional index aliases.", locationFromVueNode(file, node));
  }
  return {
    value: aliases[0],
    index: aliases[1],
    source: numericRangeSource(match[3].trim(), file, node),
    blockId: nextBindingId(state)
  };
}

// Vue and Nuxt accept `v-for="i in 5"` and count from 1. Resux iterates arrays only, so a plain whole-number
// literal is expanded here into the array [1, 2, ..., N]. The runtime does not change and pays nothing.
// `0` gives an empty list, like Vue. A number held in a variable or an expression is not a literal and stays
// unsupported. Any other number-looking literal (negative, fractional, exponent, leading zero, hex, bigint)
// is a compile error instead of a list that silently renders nothing.
const MAX_NUMERIC_RANGE = 1000;
const WHOLE_NUMBER_LITERAL = /^(?:0|[1-9]\d*)$/;
const NUMBER_LOOKING_LITERAL = /^[+-]?(?:0[xob][\da-f]+|\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?n?$/i;

function numericRangeSource(source: string, file: string, node: VueCompilerNode): string {
  if (!WHOLE_NUMBER_LITERAL.test(source)) {
    if (NUMBER_LOOKING_LITERAL.test(source)) {
      throw new ResuxCompileError(
        `v-for numeric range must be a whole number written in plain digits, like "n in 5". Got "${source}". Use an array for anything else.`,
        locationFromVueNode(file, node)
      );
    }
    return source;
  }
  const count = Number(source);
  if (count > MAX_NUMERIC_RANGE) {
    throw new ResuxCompileError(`v-for numeric range is limited to ${MAX_NUMERIC_RANGE} items. Use an array for larger lists.`, locationFromVueNode(file, node));
  }
  return `[${Array.from({ length: count }, (_, index) => index + 1).join(", ")}]`;
}

function parseBindingNames(expression: string): string[] {
  const source = `const ${expression} = null;`;
  const sf = ts.createSourceFile("temp.ts", source, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  if (sf.statements.length > 0) {
    const stmt = sf.statements[0];
    if (ts.isVariableStatement(stmt)) {
      const decl = stmt.declarationList.declarations[0];
      if (decl) {
        names.push(...collectBindingNames(decl.name));
      }
    }
  }
  return names;
}

function rewriteImportStatementText(
  statement: ts.ImportDeclaration | ts.ImportEqualsDeclaration,
  sourceFile: ts.SourceFile,
  file: string,
  componentModules?: Map<string, string>
): string {
  if (ts.isImportDeclaration(statement)) {
    const specifier = statement.moduleSpecifier;
    if (ts.isStringLiteral(specifier)) {
      const importPath = specifier.text;
      if (importPath.startsWith(".")) {
        const absoluteImported = path.resolve(path.dirname(file), importPath);
        const resolvedPath = resolveFileExtension(absoluteImported);
        const normalized = /\.vue$/.test(resolvedPath)
          ? compiledComponentSpecifier(resolvedPath, componentModules, file)
          : fileUrl(resolvedPath);
        const fullText = statement.getFullText(sourceFile);
        const start = specifier.getStart(sourceFile) - statement.getFullStart();
        const end = specifier.getEnd() - statement.getFullStart();
        return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
      }
    }
  } else if (ts.isImportEqualsDeclaration(statement)) {
    const moduleRef = statement.moduleReference;
    if (ts.isExternalModuleReference(moduleRef) && ts.isStringLiteral(moduleRef.expression)) {
      const specifier = moduleRef.expression;
      const importPath = specifier.text;
      if (importPath.startsWith(".")) {
        const absoluteImported = path.resolve(path.dirname(file), importPath);
        const resolvedPath = resolveFileExtension(absoluteImported);
        const normalized = fileUrl(resolvedPath);
        const fullText = statement.getFullText(sourceFile);
        const start = specifier.getStart(sourceFile) - statement.getFullStart();
        const end = specifier.getEnd() - statement.getFullStart();
        return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
      }
    }
  }
  return statement.getFullText(sourceFile);
}

/**
 * Throws for `import("./Thing.vue")`. The compiler maps a static .vue import to the module it produced for that file,
 * so a dynamic one would leave a path the build cannot resolve, and the bundler's "could not resolve" error sends the
 * reader looking for a bundler problem instead of at the import.
 */
function assertNoDynamicVueImport(sourceFile: ts.SourceFile, script: string, file: string): void {
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node)
      && node.expression.kind === ts.SyntaxKind.ImportKeyword
      && node.arguments.length > 0
      && ts.isStringLiteral(node.arguments[0]!)
      && /\.vue$/.test((node.arguments[0] as ts.StringLiteral).text)
    ) {
      const specifier = node.arguments[0] as ts.StringLiteral;
      throw new ResuxCompileError(
        `${specifier.text} is imported dynamically, but a .vue file has to be imported statically: the compiler maps it to the compiled component module, and a dynamic import leaves a path the build cannot resolve. Import it with a static import instead.`,
        locationFromOffset(file, script, specifier.getStart(sourceFile))
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

// The module the compiler already produced for a .vue file. A missing entry is a build error, not a reason to fall
// back to the file:// URL: that fallback is what made the build green and the page fail at request time.
function compiledComponentSpecifier(
  resolvedPath: string,
  componentModules: Map<string, string> | undefined,
  importingFile: string
): string {
  const specifier = componentModules?.get(normalizePath(resolvedPath));
  if (!specifier) {
    throw new ResuxCompileError(
      `${path.basename(importingFile)} imports ${path.basename(resolvedPath)}, but the build has no compiled module for it.`,
      locationFromOffset(importingFile, "", 0)
    );
  }
  return specifier;
}

function findProjectRoot(startFile: string): string {
  let dir = path.dirname(startFile);
  while (true) {
    if (existsSync(path.join(dir, "resux.config.ts")) || 
        existsSync(path.join(dir, "package.json")) ||
        existsSync(path.join(dir, "nuxt.config.ts"))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      break;
    }
    dir = parent;
  }
  return path.dirname(startFile);
}

const IMAGE_VIDEO_FONT_EXTENSIONS = new Set([
  ".webp", ".png", ".jpg", ".jpeg", ".svg", ".gif", ".ico", ".webm", ".mp4",
  ".wav", ".mp3", ".ogg", ".woff", ".woff2", ".ttf", ".eot"
]);

const STYLESHEET_EXTENSIONS = new Set([
  ".css", ".scss", ".sass", ".less", ".styl", ".stylus"
]);

/**
 * Every project module the compiler compiled into .resux/server/imported/, by the file it wrote. A non-bundled server
 * imports those copies from Node, so they are the right output for that path. A bundled server build resolves the same
 * source twice - once through the copy a page component imports, once through the source an island's component imports -
 * and two module records for one file is two evaluations, which for module-level state means the page render and the
 * island render disagree. buildServerBundle maps a copy back to its source with this record, so the bundled build holds
 * one module id. Keyed by the emitted file and filled by the only function that knows the naming, so the two cannot
 * drift.
 * @internal
 */
const compiledUserModuleSources = new Map<string, string>();

/**
 * The project module extensions the compiler turns into a copy the server can import from Node.
 *
 * Every other extension fell through to a file:// URL of the file on the build machine, which the bundled server build
 * then called external and shipped: the artifact named a path that exists only where it was built, and the deployment
 * failed at import time on every route with nothing to show for it at build time. A .mjs module is a project module
 * like a .js one; the extension was the only thing that separated them.
 * @internal
 */
export const COMPILED_USER_MODULE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".mts", ".cjs", ".cts"]);

/** True for an extension whose project module is compiled into a copy. @internal */
export function isCompiledUserModuleExtension(extension: string): boolean {
  return COMPILED_USER_MODULE_EXTENSIONS.has(extension.toLowerCase());
}

/** The name a compiled copy is written under: the module syntax decides, so an ES module copy is .mjs, CommonJS .cjs. */
function compiledCopyExtension(extension: string): string {
  const normalized = extension.toLowerCase();
  return normalized === ".cjs" || normalized === ".cts" ? ".cjs" : ".mjs";
}

/**
 * `\\?\UNC\server\share` and `\\?\C:\path` are the extended-length spellings of `\\server\share` and `C:\path`.
 * Kept separate from the resolution so it can be tested where the prefix does not exist.
 *
 * @internal
 */
export function stripExtendedLengthPrefix(value: string): string {
  return value.replace(/^\\\\\?\\UNC\\/, "\\\\").replace(/^\\\\\?\\/, "");
}

/**
 * Whether a project-relative path names something inside the project.
 *
 * The argument is the normalised (forward-slash) form `projectRelativePath` returns, so the needle is "../" and not
 * `..${path.sep}`: on Windows `path.sep` is a backslash, and testing a backslash needle against a forward-slash value
 * never matches - an import that resolved outside the project then reads as inside it and its web path is emitted as
 * `/../shared/x.ts`. One form throughout, rather than a native relative for the decision and a normalised one for the URL.
 *
 * @internal
 */
export function isInsideProjectRelative(relative: string): boolean {
  // Both separators, the way src/security/path-boundary.ts guards its own boundary: the value here is normalised, but a
  // guard that only knows the separator of the machine it runs on is the bug this replaces, and testing both means the
  // answer does not depend on which form it is handed.
  return (
    relative === ""
    || (relative !== ".."
      && !relative.startsWith("../")
      && !relative.startsWith("..\\")
      && !path.isAbsolute(relative))
  );
}

/**
 * A path relative to the project root, with both sides in the resolved spelling.
 *
 * `path.relative` between two spellings of one tree does not give the path inside it: a root reached through a symlink
 * and a file resolved through it are `../../<link name>/shared/x.ts` apart, which reads as "outside the project" and, as
 * a key under `server/imported*`, writes the copy outside the directory it belongs in. Every place that turns a file
 * into a project-relative path goes through here, so one spelling on both sides is the rule rather than a habit.
 *
 * @internal
 */
export function projectRelativePath(projectRoot: string, target: string, cache?: Map<string, string>): string {
  return normalizePath(
    path.relative(canonicalModuleIdentityPath(projectRoot, cache), canonicalModuleIdentityPath(target, cache)),
  );
}

/**
 * A path in the platform's own resolved spelling, for the module-identity map's keys.
 *
 * One file has more than one spelling and two spellings are two keys, so both sides of the lookup go through this. Which
 * spelling to settle on is not a free choice: it has to be one the platform itself produces for both sides, and the
 * platform's own resolution is the only call that does that - `realpathSync.native` expands a Windows 8.3 short name to
 * the long one, follows a junction or a symlink to its target, and returns an extended-length `\\?\` form in the cases
 * where the path needs one (stripped below, because an id carrying that prefix is not an id the bundler asked about). The
 * JavaScript `realpathSync` is the fallback: it follows links but leaves a short name short, which is how a root that is
 * both short-named and linked produced two keys.
 *
 * This is the KEY side only. The id handed back to the bundler must stay in the spelling the bundler uses, so
 * `resolveImportedModuleSource` rebuilds the answer from the id it was asked about rather than returning a path in this
 * form.
 *
 * @internal
 */
export function canonicalModuleIdentityPath(value: string, cache?: Map<string, string>): string {
  const cached = cache?.get(value);
  if (cached !== undefined) {
    return cached;
  }
  let resolved = value;
  try {
    resolved = typeof realpathSync.native === "function" ? realpathSync.native(value) : realpathSync(value);
  } catch {
    try {
      resolved = realpathSync(value);
    } catch {
      // A path that does not exist yet keeps its spelling; the copy it names is written later.
    }
  }
  const withoutPrefix = path.sep === "\\" ? stripExtendedLengthPrefix(resolved) : resolved;
  const spelling = normalizePath(withoutPrefix);
  cache?.set(value, spelling);
  return spelling;
}

/**
 * The source a copy stands for, or null when the id is not a copy.
 *
 * The key is looked up in the platform's resolved spelling, so whichever spelling the bundler hands over lands on the
 * entry the compiler wrote. The answer is then rebuilt in the spelling the id arrived in - `<app root as this id spells
 * it>/<the source's path inside the project>` - because the value becomes a module id: returning a path in another
 * spelling than the one the graph already holds for that source is what made Rollup keep two records of one file on a
 * Windows runner, and a root that is both short-named and linked has a third spelling to get wrong.
 *
 * @internal
 */
export function resolveImportedModuleSource(
  id: string,
  importer: string | undefined,
  outDir: string,
  cache?: Map<string, string>,
): string | null {
  const candidate = path.isAbsolute(id)
    ? id
    : (importer ? path.resolve(path.dirname(importer.split("?")[0]), id) : id);
  const candidatePath = candidate.split("?")[0];
  const key = importedServerModuleKey(canonicalModuleIdentityPath(candidatePath, cache), outDir);
  if (!key) return null;
  const relativeToOut = compiledUserModuleSources.get(key) ?? compiledUserModuleSources.get(key.toLowerCase());
  if (!relativeToOut) return null;
  // The copy sits at <output directory>/server/imported/<path>, so everything before the marker is the output directory
  // in whatever spelling this id used, and the source is that same path relative to the output directory. Last index,
  // not first: a project whose own path contains /server/imported/ would otherwise cut the id inside its own path.
  const normalizedCandidate = normalizePath(candidatePath);
  const marker = "/server/imported/";
  const at = normalizedCandidate.toLowerCase().lastIndexOf(marker);
  if (at === -1) return null;
  const outDirOfId = normalizedCandidate.slice(0, at);
  return normalizePath(path.resolve(outDirOfId, relativeToOut));
}


function ensureCompiledUserModule(
  resolvedFile: string,
  projectRoot: string,
  outDir: string,
  compiledSet = new Set<string>(),
  cacheBust?: string
): string {
  // Both sides in the resolved spelling: a project root that is a symlink (or reached through one) and a file resolved
  // through it are two spellings of one tree, and `path.relative` between two spellings climbs out of the app root - the
  // key stops naming a copy, the lookup misses, and the module is emitted twice.
  const identityRoot = canonicalModuleIdentityPath(projectRoot);
  const identityFile = canonicalModuleIdentityPath(resolvedFile);
  const relativePath = normalizePath(path.relative(identityRoot, identityFile));
  // The source's path relative to the OUTPUT directory, which is what the lookup rebuilds an id from: the output
  // directory is a direct child of the app root only for the default `buildDir`, and a project that sets
  // `buildDir: "dist/out"` would otherwise get `dist/shared/x.ts` and fail to load. Canonicalised once per compiled
  // module, not per import - the per-import cost was the one that mattered.
  const identityOutDir = canonicalModuleIdentityPath(outDir);
  const relativeToOut = normalizePath(path.relative(identityOutDir, identityFile));
  const safeRelativePath = relativePath
    .split("/")
    .map((segment) =>
      segment
        .replace(/_/g, "__")
        .replace(/[%#?]/g, (character) => `_${character.codePointAt(0)!.toString(16).toUpperCase()}_`)
    )
    .join("/")
    .replace(/\.([cm]?[jt]sx?)$/, (_match: string, extension: string) => compiledCopyExtension(`.${extension}`));
  const targetJsFile = path.join(outDir, "server", "imported", safeRelativePath);
  // Keyed by the copy's path relative to the build output: an absolute key carries the drive letter and the case the
  // platform happened to give it, and a Windows runner gave the same file two spellings - the fix then did nothing
  // there while passing on Linux.
  // The key is the path this function constructed, never one derived back from the emitted file: on a Windows runner
  // the output directory and the file can disagree in shape (a short 8.3 name on one side, a long one on the other, or
  // a drive letter in another case), and path.relative across those spellings yields something that is not the key at
  // all - the lookup then misses and the copy stays a second module on that platform only.
  const copyKey = `server/imported/${normalizePath(safeRelativePath)}`;
  // The source's path inside the project, not an absolute path: the answer the lookup gives is rebuilt in the spelling
  // the id arrived in, so a path recorded here in this build's spelling would be the wrong spelling there.
  compiledUserModuleSources.set(copyKey, relativeToOut);
  // A second key, lower-cased, for a platform whose two halves disagree about case; the lookup tries the exact one
  // first, so a case-sensitive filesystem is never merged by accident.
  compiledUserModuleSources.set(copyKey.toLowerCase(), relativeToOut);

  if (compiledSet.has(resolvedFile)) {
    return targetJsFile;
  }
  compiledSet.add(resolvedFile);

  let sourceText = "";
  try {
    sourceText = ts.sys.readFile(resolvedFile) ?? "";
  } catch {
    return resolvedFile;
  }

  const sourceFile = ts.createSourceFile(resolvedFile, sourceText, ts.ScriptTarget.ES2022, true);
  const replacements: Array<{ start: number; end: number; replacement: string }> = [];

  for (const statement of sourceFile.statements) {
    if ((ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) && statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)) {
      const specifier = statement.moduleSpecifier;
      const importPath = specifier.text;
      if (importPath.startsWith(".") || importPath.startsWith("@/") || importPath.startsWith("~/")) {
        let resolvedImported = "";
        if (importPath.startsWith(".")) {
          resolvedImported = path.resolve(path.dirname(resolvedFile), importPath);
        } else {
          resolvedImported = path.resolve(projectRoot, importPath.slice(2));
        }
        resolvedImported = resolveFileExtension(resolvedImported);
        const ext = path.extname(resolvedImported).toLowerCase();
        if (ext === ".json" && existsSync(resolvedImported) && statSync(resolvedImported).isFile()) {
          if (!isHalalScannedJsonFile(projectRoot, resolvedImported)) {
            throw new Error(
              `${relativePath} imports "${importPath}", a .json file that Halal Core does not scan. Server files can import a .json file only from inside pages, components, layouts, server, plugins, middleware, islands, composables, utils or shared (not through a symlink or a node_modules folder). Move the file into one of those folders.`,
            );
          }
          const staged = stageScannedJsonImport(resolvedImported, projectRoot, outDir);
          replacements.push({
            start: specifier.getStart(sourceFile),
            end: specifier.getEnd(),
            replacement: `${JSON.stringify(relativeImportPath(path.dirname(targetJsFile), staged))}${jsonImportAttribute(statement)}`,
          });
        } else if (isCompiledUserModuleExtension(ext) && existsSync(resolvedImported)) {
          const compiledTarget = ensureCompiledUserModule(resolvedImported, projectRoot, outDir, compiledSet, cacheBust);
          const relativeToCompiled = path.relative(path.dirname(targetJsFile), compiledTarget);
          const relativeImportPath = relativeToCompiled.startsWith(".")
            ? relativeToCompiled.replace(/\\/g, "/")
            : "./" + relativeToCompiled.replace(/\\/g, "/");
          replacements.push({
            start: specifier.getStart(sourceFile),
            end: specifier.getEnd(),
            replacement: JSON.stringify(cacheBust ? `${relativeImportPath}?t=${cacheBust}` : relativeImportPath)
          });
        }
      }
    }
  }

  replacements.sort((a, b) => b.start - a.start);
  let rewrittenSource = sourceText;
  for (const r of replacements) {
    rewrittenSource = rewrittenSource.slice(0, r.start) + r.replacement + rewrittenSource.slice(r.end);
  }

  // A CommonJS project module keeps its module syntax in the copy: transpiling it to ES modules would rewrite the very
  // exports its importers read, and Node's interop reads a .cjs file as it is.
  const isCommonJsCopy = targetJsFile.endsWith(".cjs");
  const transpiled = ts.transpileModule(rewrittenSource, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: isCommonJsCopy ? ts.ModuleKind.CommonJS : ts.ModuleKind.ES2022,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove
    }
  }).outputText;

  const targetDir = path.dirname(targetJsFile);
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }
  writeFileSync(targetJsFile, transpiled, "utf8");

  return targetJsFile;
}

function resolveServerUserModuleImport(
  resolvedPath: string,
  file: string,
  outDir?: string,
): string {
  const projectRoot = findProjectRoot(file);
  const buildOutDir = outDir ? path.resolve(outDir) : path.join(projectRoot, ".resux");
  const compiledTarget = ensureCompiledUserModule(resolvedPath, projectRoot, buildOutDir);
  return relativeImportPath(path.join(buildOutDir, "server"), compiledTarget);
}

/**
 * The import statement with its specifier text replaced, and everything around it left as it was. The three shapes that
 * stage a JSON import all need this, so it is written once: the offsets are relative to the statement's own full text,
 * which is what the compiler re-emits.
 */
function withReplacedSpecifier(
  statement: ts.Statement,
  sourceFile: ts.SourceFile,
  specifier: ts.Node,
  replacement: string,
): string {
  const fullText = statement.getFullText(sourceFile);
  const start = specifier.getStart(sourceFile) - statement.getFullStart();
  const end = specifier.getEnd() - statement.getFullStart();
  return fullText.slice(0, start) + replacement + fullText.slice(end);
}

/** The specifier a component imports a staged JSON file by, with the attribute Node needs to read it. */
function stagedJsonSpecifier(resolvedPath: string, file: string, outDir: string | undefined, statement: ts.Statement): string {
  const projectRoot = findProjectRoot(file);
  const buildOutDir = outDir ? path.resolve(outDir) : path.join(projectRoot, ".resux");
  const staged = stageScannedJsonImport(resolvedPath, projectRoot, buildOutDir);
  return JSON.stringify(relativeImportPath(path.join(buildOutDir, "server"), staged)) + jsonImportAttribute(statement);
}

function processImportDeclaration(
  statement: ts.ImportDeclaration | ts.ImportEqualsDeclaration,
  sourceFile: ts.SourceFile,
  file: string,
  client: boolean,
  outDir?: string,
  componentModules?: Map<string, string>
): string {
  if (ts.isImportDeclaration(statement)) {
    const specifier = statement.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) {
      return statement.getFullText(sourceFile);
    }
    const importPath = specifier.text;
    const isRelative = importPath.startsWith(".");
    const isAlias = importPath.startsWith("@/") || importPath.startsWith("~/");
    const ext = path.extname(importPath).toLowerCase();

    // A JSON file is a project module like any other, and a file URL of it is a path that exists only on the machine
    // that built the page. Every spelling - relative, "~", "@" - reaches this one site, so the staging is written once.
    if (!client && ext === ".json" && (isRelative || isAlias)) {
      const absoluteImported = isRelative
        ? path.resolve(path.dirname(file), importPath)
        : path.resolve(findProjectRoot(file), importPath.slice(2));
      const resolvedJson = resolveFileExtension(absoluteImported);
      if (path.extname(resolvedJson).toLowerCase() === ".json") {
        return withReplacedSpecifier(statement, sourceFile, specifier, stagedJsonSpecifier(resolvedJson, file, outDir, statement));
      }
    }

    // A .vue import names a component the compiler has already produced a module for. Both output homes put the
    // modules side by side - the server's in <out>/server, the browser's in <out>/vite-client/handlers - so the
    // sibling specifier resolves in either one.
    if (ext === ".vue" && (isRelative || isAlias)) {
      const absoluteImported = isRelative
        ? path.resolve(path.dirname(file), importPath)
        : path.resolve(findProjectRoot(file), importPath.slice(2));
      const componentSpecifier = compiledComponentSpecifier(
        resolveFileExtension(absoluteImported),
        componentModules,
        file
      );
      const fullText = statement.getFullText(sourceFile);
      const start = specifier.getStart(sourceFile) - statement.getFullStart();
      const end = specifier.getEnd() - statement.getFullStart();
      return fullText.slice(0, start) + JSON.stringify(componentSpecifier) + fullText.slice(end);
    }

    if (IMAGE_VIDEO_FONT_EXTENSIONS.has(ext) || STYLESHEET_EXTENSIONS.has(ext)) {
      if (client) {
        if (isRelative) {
          const absoluteImported = path.resolve(path.dirname(file), importPath);
          const normalized = fileUrl(absoluteImported);
          const fullText = statement.getFullText(sourceFile);
          const start = specifier.getStart(sourceFile) - statement.getFullStart();
          const end = specifier.getEnd() - statement.getFullStart();
          return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
        }
        if (isAlias) {
          const projectRoot = findProjectRoot(file);
          const absoluteImported = path.resolve(projectRoot, importPath.slice(2));
          const normalized = fileUrl(absoluteImported);
          const fullText = statement.getFullText(sourceFile);
          const start = specifier.getStart(sourceFile) - statement.getFullStart();
          const end = specifier.getEnd() - statement.getFullStart();
          return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
        }
        return statement.getFullText(sourceFile);
      } else {
        if (STYLESHEET_EXTENSIONS.has(ext)) {
          return "";
        }
        const projectRoot = findProjectRoot(file);
        let absolutePath = "";
        if (isAlias) {
          absolutePath = path.resolve(projectRoot, importPath.slice(2));
        } else if (isRelative) {
          absolutePath = path.resolve(path.dirname(file), importPath);
        } else {
          absolutePath = importPath;
        }

        let webPath = importPath;
        const relativeToRoot = projectRelativePath(projectRoot, absolutePath);
        const isInsideProject = isInsideProjectRelative(relativeToRoot);
        if (isInsideProject) {
          webPath = "/" + relativeToRoot.replace(/\\/g, "/");
        }

        const clause = statement.importClause;
        if (!clause) {
          return "";
        }

        const bindings: string[] = [];
        if (clause.name) {
          bindings.push(clause.name.text);
        }
        if (clause.namedBindings) {
          if (ts.isNamespaceImport(clause.namedBindings)) {
            bindings.push(clause.namedBindings.name.text);
          } else {
            for (const element of clause.namedBindings.elements) {
              bindings.push(element.name.text);
            }
          }
        }

        if (bindings.length === 0) {
          return "";
        }

        return bindings.map(name => `const ${name} = ${JSON.stringify(webPath)};`).join("\n");
      }
    }

    if (isRelative) {
      const absoluteImported = path.resolve(path.dirname(file), importPath);
      const resolvedPath = resolveFileExtension(absoluteImported);
      const resolvedExt = path.extname(resolvedPath).toLowerCase();

      let normalized = "";
      if (!client && isCompiledUserModuleExtension(resolvedExt)) {
        normalized = resolveServerUserModuleImport(resolvedPath, file, outDir);
      } else {
        normalized = fileUrl(resolvedPath);
      }
      
      const fullText = statement.getFullText(sourceFile);
      const start = specifier.getStart(sourceFile) - statement.getFullStart();
      const end = specifier.getEnd() - statement.getFullStart();
      return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
    }

    if (!client && isAlias) {
      const projectRoot = findProjectRoot(file);
      const absoluteImported = path.resolve(projectRoot, importPath.slice(2));
      const resolvedPath = resolveFileExtension(absoluteImported);
      const resolvedExt = path.extname(resolvedPath).toLowerCase();

      // A JSON file is a project module like any other, and a file URL of it is a path that exists only on the machine
      // that built the page. It is staged the way the compiler already stages JSON inside a compiled module.
      let normalized = "";
      if (isCompiledUserModuleExtension(resolvedExt)) {
        normalized = resolveServerUserModuleImport(resolvedPath, file, outDir);
      } else {
        normalized = fileUrl(resolvedPath);
      }
      
      const fullText = statement.getFullText(sourceFile);
      const start = specifier.getStart(sourceFile) - statement.getFullStart();
      const end = specifier.getEnd() - statement.getFullStart();
      return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
    }
  } else if (ts.isImportEqualsDeclaration(statement)) {
    const moduleRef = statement.moduleReference;
    if (ts.isExternalModuleReference(moduleRef) && ts.isStringLiteral(moduleRef.expression)) {
      const specifier = moduleRef.expression;
      const importPath = specifier.text;
      const isRelative = importPath.startsWith(".");
      const isAlias = importPath.startsWith("@/") || importPath.startsWith("~/");
      const ext = path.extname(importPath).toLowerCase();

      if (IMAGE_VIDEO_FONT_EXTENSIONS.has(ext) || STYLESHEET_EXTENSIONS.has(ext)) {
        if (client) {
          if (isRelative) {
            const absoluteImported = path.resolve(path.dirname(file), importPath);
            const normalized = fileUrl(absoluteImported);
            const fullText = statement.getFullText(sourceFile);
            const start = specifier.getStart(sourceFile) - statement.getFullStart();
            const end = specifier.getEnd() - statement.getFullStart();
            return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
          }
          if (isAlias) {
            const projectRoot = findProjectRoot(file);
            const absoluteImported = path.resolve(projectRoot, importPath.slice(2));
            const normalized = fileUrl(absoluteImported);
            const fullText = statement.getFullText(sourceFile);
            const start = specifier.getStart(sourceFile) - statement.getFullStart();
            const end = specifier.getEnd() - statement.getFullStart();
            return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
          }
          return statement.getFullText(sourceFile);
        } else {
          if (STYLESHEET_EXTENSIONS.has(ext)) {
            return "";
          }
          const projectRoot = findProjectRoot(file);
          let absolutePath = "";
          if (isAlias) {
            absolutePath = path.resolve(projectRoot, importPath.slice(2));
          } else if (isRelative) {
            absolutePath = path.resolve(path.dirname(file), importPath);
          } else {
            absolutePath = importPath;
          }

          let webPath = importPath;
          const relativeToRoot = projectRelativePath(projectRoot, absolutePath);
          const isInsideProject = isInsideProjectRelative(relativeToRoot);
          if (isInsideProject) {
            webPath = "/" + relativeToRoot.replace(/\\/g, "/");
          }

          if (!statement.name) {
            return "";
          }
          return `const ${statement.name.text} = ${JSON.stringify(webPath)};`;
        }
      }

      if (isRelative) {
        const absoluteImported = path.resolve(path.dirname(file), importPath);
        const resolvedPath = resolveFileExtension(absoluteImported);
        const resolvedExt = path.extname(resolvedPath).toLowerCase();
        
        let normalized = "";
        if (!client && isCompiledUserModuleExtension(resolvedExt)) {
          normalized = resolveServerUserModuleImport(resolvedPath, file, outDir);
        } else {
          normalized = fileUrl(resolvedPath);
        }
        
        const fullText = statement.getFullText(sourceFile);
        const start = specifier.getStart(sourceFile) - statement.getFullStart();
        const end = specifier.getEnd() - statement.getFullStart();
        return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
      }

      if (!client && isAlias) {
        const projectRoot = findProjectRoot(file);
        const absoluteImported = path.resolve(projectRoot, importPath.slice(2));
        const resolvedPath = resolveFileExtension(absoluteImported);
        const resolvedExt = path.extname(resolvedPath).toLowerCase();
        
        let normalized = "";
        if (isCompiledUserModuleExtension(resolvedExt)) {
          normalized = resolveServerUserModuleImport(resolvedPath, file, outDir);
        } else {
          normalized = fileUrl(resolvedPath);
        }
        
        const fullText = statement.getFullText(sourceFile);
        const start = specifier.getStart(sourceFile) - statement.getFullStart();
        const end = specifier.getEnd() - statement.getFullStart();
        return fullText.slice(0, start) + JSON.stringify(normalized) + fullText.slice(end);
      }
    }
  }
  return statement.getFullText(sourceFile);
}

function analyzeScript(
  script: string,
  file: string,
  inlineHandlers: GeneratedHandler[] = [],
  componentModules?: Map<string, string>
): ScriptAnalysis {
  const sourceFile = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  assertNoDynamicVueImport(sourceFile, script, file);
  const imports: string[] = [];
  const importDeclarations: (ts.ImportDeclaration | ts.ImportEqualsDeclaration)[] = [];
  const body: string[] = [];
  const bindings = new Set<string>();
  const handlerNames = new Set<string>();
  const resumableBindings = new Set<string>();
  const importedBindings = new Set<string>();
  const inlineHandlerLocals = new Map<string, string[]>();
  const templateBindings = inferTemplateBindings(script, file);
  const handlers = new Map<string, ts.Node>();
  let pageMeta: PageMeta | undefined;

  for (const h of inlineHandlers) {
    if (h.locals) {
      inlineHandlerLocals.set(h.name, h.locals);
    }
  }

  for (const statement of sourceFile.statements) {
    const text = statement.getFullText(sourceFile);
    if (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement)) {
      imports.push(rewriteImportStatementText(statement, sourceFile, file, componentModules));
      importDeclarations.push(statement);
      if (ts.isImportDeclaration(statement)) {
        const clause = statement.importClause;
        // A type-only import ("import type { X }" or "import { type X }") is erased
        // when the script compiles, so it must not become a setup binding.
        if (clause && !clause.isTypeOnly) {
          if (clause.name) {
            bindings.add(clause.name.text);
            importedBindings.add(clause.name.text);
          }
          if (clause.namedBindings) {
            if (ts.isNamespaceImport(clause.namedBindings)) {
              bindings.add(clause.namedBindings.name.text);
              importedBindings.add(clause.namedBindings.name.text);
            } else {
              for (const element of clause.namedBindings.elements) {
                if (element.isTypeOnly) {
                  continue;
                }
                bindings.add(element.name.text);
                importedBindings.add(element.name.text);
              }
            }
          }
        }
      } else if (ts.isImportEqualsDeclaration(statement) && statement.name && !statement.isTypeOnly) {
        bindings.add(statement.name.text);
        importedBindings.add(statement.name.text);
      }
      continue;
    }

    if (isDefinePageMetaStatement(statement)) {
      pageMeta = readPageMeta(statement, sourceFile, file);
      continue;
    }

    assertPageMetaIsNotExported(statement, sourceFile, file);

    body.push(text);

    if (ts.isFunctionDeclaration(statement) && statement.name) {
      bindings.add(statement.name.text);
      handlerNames.add(statement.name.text);
      handlers.set(statement.name.text, statement);
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of collectBindingNames(declaration.name)) {
          bindings.add(name);
        }

        if (ts.isIdentifier(declaration.name)) {
          if (isHandlerLikeInitializer(declaration.initializer)) {
            handlerNames.add(declaration.name.text);
            handlers.set(declaration.name.text, declaration);
          }
        }
        if (isResumableInitializer(declaration.initializer)) {
          for (const name of collectBindingNames(declaration.name)) {
            resumableBindings.add(name);
          }
        }
      }
    }
  }

  if (inlineHandlers.length > 0) {
    const inlineSource = inlineHandlers.map((handler) => handler.source).join("\n");
    const inlineSourceFile = ts.createSourceFile(`${file}?inline-handlers`, inlineSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    body.push(inlineSource);

    for (const statement of inlineSourceFile.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name) {
        bindings.add(statement.name.text);
        handlerNames.add(statement.name.text);
        handlers.set(statement.name.text, statement);
      }
    }
  }

  return {
    imports: imports.join("\n"),
    importDeclarations,
    setupBody: body.join("\n"),
    bindings: [...bindings],
    handlerNames,
    resumableBindings,
    importedBindings,
    inlineHandlerLocals,
    templateRefBindings: templateBindings.refs,
    refPropertyBindings: templateBindings.refProperties,
    handlers,
    sourceFile,
    pageMeta
  };
}

/** The name a call goes through: `ref(...)`, or `foo.useState(...)` as `useState`. */
function calleeNameOf(call: ts.CallExpression): string {
  const callee = call.expression;
  return ts.isIdentifier(callee)
    ? callee.text
    : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.name)
      ? callee.name.text
      : "";
}

/**
 * Variables that hold an async-data resource. One is often awaited through a variable before it is destructured, which is
 * the shape the composables reference shows (`const request = useFetch(url)` then `const { data } = await request`), so
 * the destructuring below can name the factory it came from.
 */
/** The async-data factory a declaration's initializer calls, if it calls one. */
function asyncDataFactoryOf(declaration: ts.VariableDeclaration): string {
  const initializer = unwrapAwaitExpression(declaration.initializer);
  if (!initializer || !ts.isCallExpression(initializer)) {
    return "";
  }
  const factoryName = calleeNameOf(initializer);
  return isAsyncDataFactory(factoryName) ? factoryName : "";
}

function collectAsyncDataVariables(sourceFile: ts.SourceFile): Map<string, string> {
  const factoryOfVariable = new Map<string, string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        continue;
      }
      const factoryName = asyncDataFactoryOf(declaration);
      if (factoryName) {
        factoryOfVariable.set(declaration.name.text, factoryName);
      }
    }
  }
  return factoryOfVariable;
}

/** The factory a declaration's initializer goes through, following a variable that holds an async-data resource. */
function initializerFactoryName(
  initializer: ts.Expression | undefined,
  factoryOfVariable: Map<string, string>,
): string {
  if (!initializer) {
    return "";
  }
  if (ts.isCallExpression(initializer)) {
    return calleeNameOf(initializer);
  }
  return ts.isIdentifier(initializer) ? factoryOfVariable.get(initializer.text) ?? "" : "";
}

type RefBinding =
  | { kind: "ref"; name: string }
  | { kind: "properties"; name: string; properties: readonly string[] };

/** What one declaration binds, as far as the template transform needs to know. */
function refBindingsOf(
  declaration: ts.VariableDeclaration,
  factoryOfVariable: Map<string, string>,
): RefBinding[] {
  const calleeName = initializerFactoryName(unwrapAwaitExpression(declaration.initializer), factoryOfVariable);
  if (ts.isIdentifier(declaration.name)) {
    if (isAsyncDataFactory(calleeName)) {
      return [{ kind: "properties", name: declaration.name.text, properties: ASYNC_DATA_RESOURCE_REF_PROPERTIES }];
    }
    if (calleeName === "useI18n") {
      return [{ kind: "properties", name: declaration.name.text, properties: I18N_REF_PROPERTIES }];
    }
    return isTemplateRefFactory(calleeName) ? [{ kind: "ref", name: declaration.name.text }] : [];
  }
  return ts.isObjectBindingPattern(declaration.name)
    ? objectRefBindings(declaration.name, calleeName)
    : [];
}

/** The names a destructuring takes out of a factory whose ref-valued properties are known. */
function objectRefBindings(pattern: ts.ObjectBindingPattern, calleeName: string): RefBinding[] {
  if (!isObjectTemplateRefFactory(calleeName)) {
    return [];
  }
  const bindings: RefBinding[] = [];
  for (const element of pattern.elements) {
    if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) {
      continue;
    }
    const propertyName = element.propertyName && ts.isIdentifier(element.propertyName)
      ? element.propertyName.text
      : element.name.text;
    if (isObjectTemplateRefBinding(calleeName, propertyName)) {
      bindings.push({ kind: "ref", name: element.name.text });
    }
  }
  return bindings;
}

/** Locals initialized from a factory that returns a ref, and the ones whose ref-valued properties are known. */
function collectRefBindings(
  sourceFile: ts.SourceFile,
  factoryOfVariable: Map<string, string>,
): { bindings: Set<string>; refProperties: Map<string, readonly string[]> } {
  const bindings = new Set<string>();
  const refProperties = new Map<string, readonly string[]>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      for (const binding of refBindingsOf(declaration, factoryOfVariable)) {
        if (binding.kind === "properties") {
          refProperties.set(binding.name, binding.properties);
        } else {
          bindings.add(binding.name);
        }
      }
    }
  }
  return { bindings, refProperties };
}

/** Imported names. An imported ref still needs an explicit `.value` in the template; that is the boundary. */
function collectImportedNames(sourceFile: ts.SourceFile): Set<string> {
  const imported = new Set<string>();
  for (const statement of sourceFile.statements) {
    for (const name of importedNamesOf(statement)) {
      imported.add(name);
    }
  }
  return imported;
}

/** The names one import declaration binds. */
function importedNamesOf(statement: ts.Statement): string[] {
  if (!ts.isImportDeclaration(statement) || !statement.importClause) {
    return [];
  }
  const clause = statement.importClause;
  const names = clause.name ? [clause.name.text] : [];
  const named = clause.namedBindings;
  if (named && ts.isNamedImports(named)) {
    return [...names, ...named.elements.map((element) => element.name.text)];
  }
  return named && ts.isNamespaceImport(named) ? [...names, named.name.text] : names;
}

/** Whether the compiler can see this initializer is a value rather than a ref. */
function isPlainValueInitializer(initializer: ts.Expression | undefined): boolean {
  if (!initializer) {
    return false;
  }
  return ts.isObjectLiteralExpression(initializer)
    || ts.isArrayLiteralExpression(initializer)
    || ts.isStringLiteralLike(initializer)
    || ts.isNumericLiteral(initializer)
    || initializer.kind === ts.SyntaxKind.TrueKeyword
    || initializer.kind === ts.SyntaxKind.FalseKeyword
    || ts.isNewExpression(initializer);
}

/** The names one declaration binds, whether it names them or destructures them. */
function declaredNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }
  const names: string[] = [];
  for (const element of name.elements) {
    if (ts.isBindingElement(element) && ts.isIdentifier(element.name)) {
      names.push(element.name.text);
    }
  }
  return names;
}

/** A name whose initializer is a literal, a `new`, a defineProps result, or a destructured prop entry. */
function collectPlainValueNames(sourceFile: ts.SourceFile): Set<string> {
  const plainValues = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      for (const name of plainValueNamesOf(declaration)) {
        plainValues.add(name);
      }
    }
  }
  return plainValues;
}

/** The names one declaration binds when its value is something the compiler can see is not a ref. */
function plainValueNamesOf(declaration: ts.VariableDeclaration): string[] {
  const initializer = unwrapAwaitExpression(declaration.initializer);
  const callee = initializer && ts.isCallExpression(initializer) ? calleeNameOf(initializer) : "";
  const isProps = callee === "defineProps";
  return isProps || isPlainValueInitializer(initializer) || isPlainFactoryCall(initializer)
    ? declaredNames(declaration.name)
    : [];
}

// A factory whose result is always a proxy of the object it was handed, never a ref: `reactive()` returns
// `createReactiveObject(target, false, ...)`, so reading the local needs no `unref`. Without this, every read of a
// `reactive()` local carried an `unref(...)` that returns the same proxy it was given - correct, and seven bytes per
// read for nothing.
// `readonly()` is deliberately not here. It proxies whatever it is handed, and `readonly(someRef)` is a ref: `unref`
// unwraps it, while a plain read would print the ref object, which is the defect this rule exists to remove.
const PLAIN_FACTORY_CALLS = new Set<string>(["reactive"]);

function isPlainFactoryCall(initializer: ts.Expression | undefined): boolean {
  return initializer !== undefined
    && ts.isCallExpression(initializer)
    && PLAIN_FACTORY_CALLS.has(calleeNameOf(initializer));
}

/**
 * Whether a node-flags word has a flag set. TypeScript stores flags as a bitfield, so this is a bitwise test on purpose:
 * `ts.NodeFlags.Const` is one bit of that word, and asking whether the bit is set is not a boolean conjunction. Static
 * analysis reads `&` as a likely `&&`, which is why the intent is written once here and every flag test goes through it.
 */
function hasFlag(flags: ts.NodeFlags, flag: ts.NodeFlags): boolean {
  return (flags & flag) !== 0; // NOSONAR: a bitfield test, not a boolean conjunction.
}

/** Locals a write can target: `let` and `var`. A `const` local can only be written through `.value`. */
function collectMutableLocals(sourceFile: ts.SourceFile): Set<string> {
  const mutableLocals = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement) || hasFlag(statement.declarationList.flags, ts.NodeFlags.Const)) {
      continue;
    }
    for (const declaration of statement.declarationList.declarations) {
      for (const name of declaredNames(declaration.name)) {
        mutableLocals.add(name);
      }
    }
  }
  return mutableLocals;
}

function inferTemplateBindings(script: string, file: string): { refs: Set<string>; refProperties: Map<string, readonly string[]>; plainValues: Set<string>; mutableLocals: Set<string> } {
  const sourceFile = ts.createSourceFile(file, script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const factoryOfVariable = collectAsyncDataVariables(sourceFile);
  const { bindings, refProperties } = collectRefBindings(sourceFile, factoryOfVariable);
  // An imported name is a known binding, and the common case is a plain object, so a member read on it stays a plain
  // member read. The plain-value names and the mutable locals are collected on their own so each rule stays readable.
  const plainValues = collectImportedNames(sourceFile);
  for (const name of collectPlainValueNames(sourceFile)) {
    plainValues.add(name);
  }
  return {
    refs: bindings,
    refProperties,
    plainValues,
    mutableLocals: collectMutableLocals(sourceFile),
  };
}

function unwrapAwaitExpression(node: ts.Expression | undefined): ts.Expression | undefined {
  return node && ts.isAwaitExpression(node) ? node.expression : node;
}

// A setup local initialized from one of these factories holds a ref, so the template transform reads the local
// through `.value`. Every name here has to return a ref: a factory that returns a plain value (useResuxImage returns
// a function) must not be listed, or every template read of that local silently renders undefined. The list is
// exported so tests/template-ref-factories-return-refs.test.ts can call each one and fail when a name does not.
export const TEMPLATE_REF_FACTORY_NAMES = [
  "ref",
  "computed",
  "toRef",
  "useState",
  "useGlobalState",
  "defineModel",
  "useError"
] as const;

// useAsyncData and useFetch return an AsyncDataResource, not a ref. The resource itself must not be read through
// `.value` (`{{ request }}` is the object), but its ref-valued properties must (`{{ request.data }}`). This is the
// ref-valued property set of AsyncDataResource in src/runtime/index.ts, and
// tests/async-data-resource-template-unwrap.test.ts reads that interface and fails when the two disagree, so a new
// ref property cannot render empty in silence.
/** @internal */
export const ASYNC_DATA_RESOURCE_REF_PROPERTIES = ["data", "value", "pending", "error"] as const;

// useI18n() returns UseI18nResult (src/i18n/index.ts), a plain object whose `locale` and `dir` are computed refs.
// Same rule as the resource: the object itself is not a ref, its ref-valued properties are. Enumerated from that
// interface and guarded by tests/i18n-ref-properties-template-unwrap.test.ts.
/** @internal */
export const I18N_REF_PROPERTIES = ["locale", "dir"] as const;

function isTemplateRefFactory(name: string): boolean {
  return (TEMPLATE_REF_FACTORY_NAMES as readonly string[]).includes(name);
}

function isAsyncDataFactory(name: string): boolean {
  return ["useAsyncData", "useFetch"].includes(name);
}

function isObjectTemplateRefFactory(name: string): boolean {
  return isAsyncDataFactory(name) || name === "toRefs" || name === "useI18n";
}

function isObjectTemplateRefBinding(factory: string, property: string): boolean {
  if (factory === "toRefs") {
    return true;
  }
  if (factory === "useI18n") {
    return property === "locale" || property === "dir";
  }
  return ["data", "pending", "error", "value"].includes(property);
}

/**
 * `export default definePageMeta({...})` reads like a declaration and does nothing: the compiler only reads a bare
 * `definePageMeta({...})` statement, so the page would compile with no meta at all and no complaint. Name the fix
 * instead of leaving a page that quietly ignores what it declared.
 */
function assertPageMetaIsNotExported(statement: ts.Statement, sourceFile: ts.SourceFile, file: string): void {
  const call = ts.isExportAssignment(statement) ? unwrapPageMetaCall(statement.expression) : undefined;
  const callee = call && ts.isIdentifier(call.expression) ? call.expression.text : undefined;
  if (callee !== "definePageMeta") {
    return;
  }
  throw new ResuxCompileError(
    "definePageMeta must be a bare statement, not exported: write `definePageMeta({...})` on its own line. An "
      + "exported call is never read, so the page would compile with no page meta and no error.",
    locationFromTsNode(file, sourceFile, statement),
  );
}

/** `(definePageMeta({...}))` and `definePageMeta({...}) satisfies X` reach the same call. */
function unwrapPageMetaCall(expression: ts.Expression): ts.CallExpression | undefined {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isAsExpression(current)
    || ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return ts.isCallExpression(current) ? current : undefined;
}

function isDefinePageMetaStatement(statement: ts.Statement): boolean {
  return ts.isExpressionStatement(statement)
    && ts.isCallExpression(statement.expression)
    && ts.isIdentifier(statement.expression.expression)
    && statement.expression.expression.text === "definePageMeta";
}

function readPageMeta(statement: ts.Statement, sourceFile: ts.SourceFile, file: string): PageMeta {
  if (!isDefinePageMetaStatement(statement)) {
    return {};
  }

  const call = (statement as ts.ExpressionStatement).expression as ts.CallExpression;
  const firstArg = call.arguments[0];
  if (!firstArg || !ts.isObjectLiteralExpression(firstArg)) {
    throw new ResuxCompileError("definePageMeta only supports an object literal in Resux.", locationFromTsNode(file, sourceFile, statement));
  }

  return readObjectLiteral(firstArg, sourceFile, file) as PageMeta;
}

function readObjectLiteral(node: ts.ObjectLiteralExpression, sourceFile: ts.SourceFile, file: string): Record<string, unknown> {
  const output: Record<string, unknown> = {};

  for (const property of node.properties) {
    if (!ts.isPropertyAssignment(property)) {
      throw new ResuxCompileError("Only plain object properties are supported here.", locationFromTsNode(file, sourceFile, property));
    }

    const name = readPropertyName(property.name, sourceFile, file);
    output[name] = readLiteralValue(property.initializer, sourceFile, file);
  }

  return output;
}

function readLiteralValue(node: ts.Expression, sourceFile: ts.SourceFile, file: string): unknown {
  if (ts.isStringLiteralLike(node)) {
    return node.text;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword) {
    return true;
  }
  if (node.kind === ts.SyntaxKind.FalseKeyword) {
    return false;
  }
  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((element) => readLiteralValue(element as ts.Expression, sourceFile, file));
  }
  if (ts.isObjectLiteralExpression(node)) {
    return readObjectLiteral(node, sourceFile, file);
  }

  throw new ResuxCompileError("Only JSON-like literals are supported here.", locationFromTsNode(file, sourceFile, node));
}

function readPropertyName(name: ts.PropertyName, sourceFile: ts.SourceFile, file: string): string {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }

  throw new ResuxCompileError("Only simple property names are supported here.", locationFromTsNode(file, sourceFile, name));
}

// Vue instance properties that a Vue template can reach but a Resux template does not provide. Naming the
// replacement is the difference between a fixable error and a puzzling one.
const RESUX_UNSUPPORTED_INSTANCE_MEMBERS: Record<string, string> = {
  $emit: 'declare the event in <script setup> with const emit = defineEmits(["save"]) and call emit("save") from a top-level function',
  $attrs: "read the attributes in <script setup> and return what the template needs from a top-level function",
  $slots: "read the slots in <script setup> and return what the template needs from a top-level function",
  $refs: "use a template ref declared in <script setup>",
  $props: "use the props returned by defineProps",
  $el: "use a template ref declared in <script setup>",
  $parent: "pass what the component needs as a prop",
};

function unsupportedInstanceMember(handler: string): string | null {
  const match = /^\$[A-Za-z]+/.exec(handler.trim());
  return match ? match[0] : null;
}

function unsupportedHandlerMessage(handler: string): string {
  const member = unsupportedInstanceMember(handler);
  const replacement = member ? RESUX_UNSUPPORTED_INSTANCE_MEMBERS[member] : undefined;
  if (member && replacement) {
    return unsupportedInstanceMemberMessage(handler, member, replacement);
  }
  if (member) {
    return unsupportedInstanceMemberMessage(handler, member, "move the call into a top-level function in <script setup>");
  }
  return `Handler "${handler}" must be a top-level function or arrow function.`;
}

function unsupportedInstanceMemberMessage(handler: string, member: string, replacement: string): string {
  return `"${member}" is not available in Resux templates. Instead, ${replacement}. (handler "${handler}")`;
}

// A handler that reaches a Vue instance property is reported as an unsupported capture, so the same naming has to
// happen there; otherwise the user is told to access "globalThis.$emit".
function unsupportedCaptureMessage(handler: string, capture: string): string {
  const replacement = RESUX_UNSUPPORTED_INSTANCE_MEMBERS[capture];
  if (replacement) {
    return unsupportedInstanceMemberMessage(handler, capture, replacement);
  }
  return `Handler "${handler}" captures "${capture}", which is not resumable in Resux. If this is a client or browser API, access it via "globalThis.${capture}" or move client-only logic into onMounted() or useClientEnhancement(). See ${resuxDocsUrl("/guide/resumability-handlers")} for allowed globals and resumability rules.`;
}

function validateTemplateHandlers(events: TemplateEvent[], analysis: ScriptAnalysis, file: string, fullSource: string, templateLocals: string[] = []): void {
  const allowedHandlers = new Set([...analysis.handlerNames, ...templateLocals]);
  for (const event of events) {
    if (!allowedHandlers.has(event.handler)) {
      throw new ResuxCompileError(unsupportedHandlerMessage(event.handler), locationFromOffset(file, fullSource, 0));
    }

    const handlerNode = analysis.handlers.get(event.handler);
    if (!handlerNode) {
      continue;
    }

    const locals = analysis.inlineHandlerLocals.get(event.handler) ?? [];
    const unsupportedCapture = findUnsupportedCapture(handlerNode, event.handler, analysis, locals);
    if (unsupportedCapture) {
      throw new ResuxCompileError(
        unsupportedCaptureMessage(event.handler, unsupportedCapture),
        locationFromTsNode(file, analysis.sourceFile, handlerNode)
      );
    }
  }
}

function findUnsupportedCapture(
  node: ts.Node,
  handlerName: string,
  analysis: ScriptAnalysis,
  templateLocals: string[] = []
): string | null {
  const locals = new Set<string>([handlerName, "event", ...templateLocals]);
  const allowedTopLevel = new Set([
    ...analysis.resumableBindings,
    ...analysis.handlerNames,
    ...analysis.importedBindings
  ]);

  function registerPattern(name: ts.BindingName): void {
    for (const binding of collectBindingNames(name)) {
      locals.add(binding);
    }
  }

  if (ts.isFunctionDeclaration(node)) {
    for (const parameter of node.parameters) {
      registerPattern(parameter.name);
    }
  }

  if (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer))) {
    for (const parameter of node.initializer.parameters) {
      registerPattern(parameter.name);
    }
  }

  let unsupported: string | null = null;

  function visit(current: ts.Node): void {
    if (unsupported) {
      return;
    }

    if (ts.isTypeNode(current)) {
      return;
    }

    if (ts.isVariableDeclaration(current)) {
      registerPattern(current.name);
    }

    if (ts.isIdentifier(current) && isValueIdentifier(current)) {
      const name = current.text;
      if (!locals.has(name) && !RESUMABLE_HANDLER_ALLOWED_GLOBALS.has(name) && !allowedTopLevel.has(name)) {
        unsupported = name;
        return;
      }
    }

    ts.forEachChild(current, visit);
  }

  ts.forEachChild(node, visit);
  return unsupported;
}

function isValueIdentifier(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) {
    return true;
  }
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) {
    return false;
  }
  if (ts.isPropertyAssignment(parent) && parent.name === node) {
    return false;
  }
  if ((ts.isVariableDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isParameter(parent)) && parent.name === node) {
    return false;
  }
  if (ts.isBindingElement(parent) && parent.name === node) {
    return false;
  }
  return true;
}

function isHandlerLikeInitializer(node: ts.Expression | undefined): boolean {
  return Boolean(node && (ts.isArrowFunction(node) || ts.isFunctionExpression(node)));
}

function isResumableInitializer(node: ts.Expression | undefined): boolean {
  if (!node) {
    return false;
  }
  if (ts.isNumericLiteral(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return true;
  }
  if (node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) {
    return true;
  }
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    return true;
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
    if (node.expression.text.startsWith("use")) {
      return true;
    }
    return [
      "ref",
      "reactive",
      "computed",
      "readonly",
      "toRef",
      "toRefs",
      "watch",
      "watchEffect",
      "useState",
      "useAsyncData",
      "useRoute",
      "useRouter",
      "useRuntimeConfig",
      "useResuxApp",
      "useResuxImage",
      "usePackageReady",
      "defineProps",
      "defineEmits",
      "defineSlots",
      "defineModel"
    ].includes(node.expression.text);
  }
  if (ts.isAwaitExpression(node) && ts.isCallExpression(node.expression) && ts.isIdentifier(node.expression.expression)) {
    if (node.expression.expression.text.startsWith("use")) {
      return true;
    }
    return ["useAsyncData", "useFetch"].includes(node.expression.expression.text);
  }
  return false;
}

function collectBindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }

  const names: string[] = [];
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) {
      names.push(...collectBindingNames(element.name));
    }
  }
  return names;
}

function createComponentModuleSource(options: {
  id: string;
  name: string;
  file: string;
  template: TemplateNode[];
  templateRefs?: string[];
  templateForRefs?: string[];
  analysis: ScriptAnalysis;
  styles: ComponentStyle[];
  styleScopeId?: string;
  client: boolean;
  expressions?: { id: string; original: string; transformed: string; locals: string[]; foldedRawText?: boolean }[];
  outDir?: string;
  componentModules?: Map<string, string>;
}): string {
  const importPath = options.client ? "/__resux/runtime-client.mjs" : "resuxjs/runtime";
  const factory = options.client ? "createClientComponent" : "defineComponent";
  const attrOptions = readAttrFallthroughOptions(options.analysis.sourceFile);
  
  // A component's template reads its props by name, the way Vue does, and the render scope is what a template
  // lookup can see, so the declared props belong on it. Only when the author did not assign defineProps to a
  // variable: then `props` is already their own binding and theirs to keep.
  const declaredPropNames = attrOptions.props ?? [];
  const propsOnScope = declaredPropNames.length > 0 && !options.analysis.bindings.includes("props");
  const expressionClosures = (options.expressions ?? []).map((expr) => {
    const destructure = expr.locals.length > 0
      ? expr.locals.map(id => `let ${id} = (locals && "${id}" in locals) ? locals.${id} : (scope && "${id}" in scope) ? scope.${id} : (scope && scope.props && typeof scope.props === "object" && "${id}" in scope.props) ? scope.props.${id} : (typeof globalThis !== "undefined" && "${id}" in globalThis) ? globalThis.${id} : undefined;
      if (typeof ${id} === "string" && ${id}.startsWith("__rx_callback:")) {
        const parts = ${id}.split(":");
        const cbScopeId = parts[2];
        const cbHandler = parts[3];
        ${id} = async (...args) => {
          const payload = globalThis.__RESUX__;
          if (payload && payload.scopes[cbScopeId]) {
            const comp = await importComponent(payload.scopes[cbScopeId].moduleId, payload.modules, devImportRevision);
            let sRec = scopeCache.get(cbScopeId);
            if (!sRec) {
              sRec = await comp.createScope(payload.scopes[cbScopeId], payload.route);
              scopeCache.set(cbScopeId, sRec);
            }
            const patches = await comp.run(sRec, cbHandler, args[0]);
            const serialized = comp.serialize(sRec);
            payload.scopes[cbScopeId].props = serialized.props;
            payload.scopes[cbScopeId].state = serialized.state;
            payload.scopes[cbScopeId].asyncData = serialized.asyncData;
            applyPatches(cbScopeId, patches);
          }
        };
      }`).join("\n      ")
      : "";
    return `    ${JSON.stringify(expr.id)}: function(scope, locals) {
      ${destructure}
      return (${expr.transformed});
    },`;
  }).join("\n");

  // A folded raw-text value calls the renderer's stringifyValue, so the module imports it under a private name. The
  // flag comes from the fold that registered the expression, not from searching the generated source.
  const usesRawTextStringify = (options.expressions ?? []).some((expr) => expr.foldedRawText === true);
  const importsText = (options.analysis.importDeclarations ?? []).map((decl) => {
    return processImportDeclaration(
      decl,
      options.analysis.sourceFile,
      options.file,
      options.client,
      options.outDir,
      options.componentModules,
    );
  }).filter(Boolean).join("\n");

  const source = [
    `import { ${factory}${usesRawTextStringify ? ", stringifyValue as __rx_text" : ""} } from ${JSON.stringify(importPath)};`,
    importsText,
    `const __template = ${JSON.stringify(options.template, null, 2)};`,
    `async function __rx_setup(__ctx) {`,
    `const { ${COMPONENT_SETUP_GLOBALS.join(", ")} } = __ctx;`,
    options.analysis.setupBody,
    propsOnScope ? `const __rx_props = __ctx.defineProps();` : "",
    `const __rx_expressions = {`,
    expressionClosures,
    `};`,
    `return { ${options.analysis.bindings.join(", ")}${propsOnScope ? ", props: __rx_props" : ""}, __rx_expressions };`,
    `}`,
    `export default ${factory}({`,
    `id: ${JSON.stringify(options.id)},`,
    `name: ${JSON.stringify(options.name)},`,
    // Browser modules never read the source path, and it would put the build machine's absolute path in every
    // visitor's download and make the content hash depend on the folder the app was built in.
    options.client ? "" : `file: ${JSON.stringify(normalizePath(options.file))},`,
    `script: __rx_setup,`,
    `template: __template,`,
    `templateRefs: ${JSON.stringify(options.templateRefs ?? [])},`,
    `templateForRefs: ${JSON.stringify(options.templateForRefs ?? [])}`,
    `handlers: ${JSON.stringify([...options.analysis.handlerNames])},`,
    `styles: ${JSON.stringify(options.styles)},`,
    `styleScopeId: ${JSON.stringify(options.styleScopeId)},`,
    `meta: ${JSON.stringify(options.analysis.pageMeta ?? {})},`,
    `declaredProps: ${JSON.stringify(attrOptions.props)},`,
    `inheritAttrs: ${attrOptions.inherit}`,
    `});`
  ].join("\n");

  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove
    }
  }).outputText;
}

function createVueIslandClientSource(island: VueIslandRecord, entryDir: string): string {
  const componentImport = relativeImportPath(entryDir, island.file);
  return [
    `import { createApp, createSSRApp } from "vue";`,
    `import Component from ${JSON.stringify(componentImport)};`,
    `export function mount(el, props = {}) {`,
    `  // A container the server rendered the island into is hydrated: the markup is adopted, not rebuilt. Any other`,
    `  // container is client-only (marked so, or served by a build without a server renderer) and is mounted into.`,
    `  const hydrate = el.hasAttribute("data-rx-vue-ssr");`,
    `  const app = (hydrate ? createSSRApp : createApp)(Component, props);`,
    `  app.mount(el);`,
    `  return app;`,
    `}`,
    `export default { mount };`
  ].join("\n");
}

// The server half of an island: renders the same component to HTML from the same serialized props the browser
// hydrates with. Built into the server bundle only, so a build without one serves the island client-only.
function createVueIslandServerSource(island: VueIslandRecord, entryDir: string): string {
  const componentImport = relativeImportPath(entryDir, island.file);
  return [
    `import { createSSRApp } from "vue";`,
    `import { renderToString } from "resuxjs/vue-server-renderer";`,
    `import Component from ${JSON.stringify(componentImport)};`,
    `export default function render(props = {}) {`,
    `  return renderToString(createSSRApp(Component, props));`,
    `}`
  ].join("\n");
}

function relativeImportPath(fromDir: string, file: string): string {
  const relative = normalizePath(path.relative(fromDir, file));
  return relative.startsWith(".") ? relative : `./${relative}`;
}

const warnedSnapshotOverrides = new Set<string>();

/**
 * Warns when a page's snapshot entry replaces an app-level one for the same target.
 *
 * A page entry winning over an app entry is deliberate - the more specific declaration wins, so a page can override the
 * badge a layout shows. What was not deliberate was the silence: the app entry disappears for that route and nothing
 * says which file did it. Both sides are named, the app key and path and the page file, because either one is what
 * someone has to open to find out why the value changed.
 * @internal
 */
export function warnAboutSnapshotOverrides(
  appSnapshot: SnapshotEntry[],
  routes: RouteManifestRecord[],
): void {
  if (appSnapshot.length === 0 || typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  const appByTarget = new Map(appSnapshot.map((entry) => [entry.target, entry]));
  for (const route of routes) {
    const pageEntries = normalizeSnapshotEntries(route.meta?.snapshot);
    for (const entry of pageEntries) {
      const appEntry = appByTarget.get(entry.target);
      if (!appEntry) {
        continue;
      }
      const dedupeKey = `${route.file}|${entry.target}`;
      if (warnedSnapshotOverrides.has(dedupeKey)) {
        continue;
      }
      warnedSnapshotOverrides.add(dedupeKey);
      console.warn(
        `[resux] Warning: snapshot target "${entry.target}" is declared in the app config (key "${appEntry.key}", path "${appEntry.path}") and again on ${normalizePath(route.file)} (key "${entry.key}", path "${entry.path}"). The page entry wins, so the app value is not shown on this route; remove one of them if that is not what you meant.`,
      );
    }
  }
}

function createServerManifestSource(
  routes: RouteManifestRecord[],
  components: CompiledComponent[],
  layouts: CompiledComponent[],
  plugins: CompiledPlugin[],
  middleware: CompiledMiddleware[],
  serverMiddleware: CompiledServerMiddleware[],
  serverHandlers: ServerHandlerRecord[],
  serverRenderedIslands: VueIslandRecord[],
  vueIslands: VueIslandRecord[],
  app?: CompiledComponent,
  error?: CompiledComponent,
  runtimeConfig: Record<string, unknown> = {},
  buildOptions: BuildOptions = {},
  appRoot = process.cwd(),
  runtimeClientSrc?: string,
  entrySrc?: Record<string, string>,
  islandCss?: Record<string, string[]>,
  siteOrigin?: string,
  usesImagePipeline = false
): string {
  const entryUrl = (kind: "handlers" | "plugins" | "middleware" | "vue-islands", name: string): string =>
    entrySrc?.[`${kind}/${name}`] ?? `/__resux/${kind}/${name}.mjs`;
  const importSuffix = buildOptions.vite === "dev" ? `?t=${Date.now()}` : "";
  const serverPlugins = plugins.filter((entry) => entry.mode !== "client");
  const clientPlugins = plugins.filter((entry) => entry.mode !== "server");
  const serverRouteMiddleware = middleware.filter((entry) => entry.mode !== "client");
  const clientRouteMiddleware = middleware.filter((entry) => entry.mode !== "server");
  const imports = components.map((component) => `import ${component.id} from "./${component.id}.mjs${importSuffix}";`).join("\n");
  const pluginImports = serverPlugins.map((plugin) => `import ${plugin.id} from "./resux-plugins/${plugin.id}.mjs${importSuffix}";`).join("\n");
  const middlewareImports = serverRouteMiddleware.map((entry) => `import ${entry.id} from "./resux-middleware/${entry.id}.mjs${importSuffix}";`).join("\n");
  const serverMiddlewareImports = serverMiddleware.map((entry) => `import ${entry.id} from "./request-middleware/${entry.id}.mjs${importSuffix}";`).join("\n");
  // Each island's renderer is imported when that island is first rendered. A static import would make this manifest
  // un-importable on its own, because it would name the island's .vue source and only a bundler can compile that.
  const islandRendererEntries = serverRenderedIslands
    .map((island) => `${JSON.stringify(island.name)}: async (props) => (await import("./vue-islands/${island.name}.mjs${importSuffix}")).default(props)`)
    .join(",\n");
  const handlerImports = serverHandlers.map((handler) => `import ${handler.id} from "./handlers/${handler.id}.mjs${importSuffix}";`).join("\n");
  const componentEntries = components.map((component) => `${JSON.stringify(component.name)}: ${component.id}`).join(",\n");
  const layoutEntries = layouts.map((layout) => `${JSON.stringify(layoutNameFromFile(layout.file))}: ${layout.id}`).join(",\n");
  const moduleEntries = components
    .map((component) => `${JSON.stringify(component.id)}: ${JSON.stringify(entryUrl("handlers", component.id))}`)
    .join(",\n");
  const vueIslandEntries = vueIslands
    .map((island) => `${JSON.stringify(island.name)}: ${JSON.stringify(entryUrl("vue-islands", island.name))}`)
    .join(",\n");
  // The stylesheet files each island's own module imports, kept beside the entry URLs rather than inside them: the
  // client payload carries the entry URL per island and has no use for a CSS path, while the document head needs the
  // CSS and not the URL.
  const vueIslandCssEntries = Object.entries(islandCss ?? {})
    .map(([name, files]) => `${JSON.stringify(name)}: ${JSON.stringify(files)}`)
    .join(",\n");
  const pluginEntries = serverPlugins
    .map((plugin) => plugin.id)
    .join(",\n");
  // The client records below are serialized into every page's inline payload, so they carry no `file`: the browser
  // loads each module by `src` and never reads a source path, and a path here would publish the build machine's
  // directory layout to every visitor in view-source. The server records and the build manifest keep their paths,
  // because those never leave the server.
  const clientPluginEntries = clientPlugins
    .map((plugin) => `{
      id: ${JSON.stringify(plugin.id)},
      mode: ${JSON.stringify(plugin.mode)},
      src: ${JSON.stringify(entryUrl("plugins", plugin.id))}
    }`)
    .join(",\n");
  const middlewareEntries = serverRouteMiddleware
    .map((entry) => `{
      id: ${JSON.stringify(entry.id)},
      name: ${JSON.stringify(entry.name)},
      file: ${JSON.stringify(normalizePath(entry.file))},
      global: ${JSON.stringify(entry.global)},
      mode: ${JSON.stringify(entry.mode)},
      handler: ${entry.id}
    }`)
    .join(",\n");
  const clientMiddlewareEntries = clientRouteMiddleware
    .map((entry) => `{
      id: ${JSON.stringify(entry.id)},
      name: ${JSON.stringify(entry.name)},
      global: ${JSON.stringify(entry.global)},
      mode: ${JSON.stringify(entry.mode)},
      src: ${JSON.stringify(entryUrl("middleware", entry.id))}
    }`)
    .join(",\n");
  const serverMiddlewareEntries = serverMiddleware
    .map((entry) => `{
      id: ${JSON.stringify(entry.id)},
      file: ${JSON.stringify(normalizePath(entry.file))},
      handler: ${entry.id}
    }`)
    .join(",\n");
  const serverHandlerEntries = serverHandlers
    .map((handler) => `{
      id: ${JSON.stringify(handler.id)},
      path: ${JSON.stringify(handler.path)},
      method: ${JSON.stringify(handler.method ?? null)},
      file: ${JSON.stringify(normalizePath(handler.file))},
      params: ${JSON.stringify(handler.params)},
      handler: ${handler.id},
      match: createHandlerMatcher(${JSON.stringify(handler.path)})
    }`)
    .join(",\n");
  const routeEntries = routes
    .map((route) => {
      const component = components.find((candidate) => candidate.id === route.componentId);
      if (!component) {
        throw new Error(`Missing compiled component for ${route.file}.`);
      }
      return `{
        id: ${JSON.stringify(route.id)},
        path: ${JSON.stringify(route.path)},
        file: ${JSON.stringify(normalizePath(route.file))},
        params: ${JSON.stringify(route.params)},
        meta: ${JSON.stringify(route.meta ?? {})},
        component: ${route.componentId},
        match: createMatcher(${JSON.stringify(route.path)})
      }`;
    })
    .join(",\n");
  const appHead = createAppHead(runtimeConfig, appRoot, buildOptions.vite !== "dev");
  const appSnapshot = normalizeSnapshotEntries((runtimeConfig as ResuxConfig).snapshot);
  warnAboutSnapshotOverrides(appSnapshot, routes);
  const appRuntimeConfig = createRuntimeConfig(runtimeConfig);
  const routeRules = createRouteRules(runtimeConfig);

  return `${imports}
${pluginImports}
${middlewareImports}
${serverMiddlewareImports}
${handlerImports}
export const app = ${app ? app.id : "undefined"};
export const errorComponent = ${error ? error.id : "undefined"};
export const components = {
${componentEntries}
};
export const layouts = {
${layoutEntries}
};
export const modules = {
${moduleEntries}
};
export const vueIslands = {
${vueIslandEntries}
};
// The number, written by the build that found them, so a consumer never has to count the list above by reading it: a
// deploy step that reads zero on an artifact that has islands is the failure its guard exists to prevent.
export const vueIslandCount = ${vueIslands.length};
export const vueIslandCss = {
${vueIslandCssEntries}
};
// Whether this build's app uses the image pipeline, so a deploy step carries the image optimizer when it is needed and
// leaves its 19 MB behind when it is not. Always written, false included: a deploy that finds no flag is reading an
// artifact from before this export existed and has to guess, and "no flag" must never mean "this build needed nothing".
export const usesImagePipeline = ${usesImagePipeline ? "true" : "false"};
${buildsWithoutIslandServerRendering(runtimeConfig) ? 'export const islandsServer = "client-only";\n' : ""}${serverRenderedIslands.length > 0 ? `export const vueIslandRenderers = {\n${islandRendererEntries}\n};\n` : ""}
export const resuxPlugins = [
${pluginEntries}
];
export const clientPlugins = [
${clientPluginEntries}
];
export const middleware = [
${middlewareEntries}
];
export const clientMiddleware = [
${clientMiddlewareEntries}
];
export const serverMiddleware = [
${serverMiddlewareEntries}
];
export const serverHandlers = [
${serverHandlerEntries}
];
export const runtimeConfig = ${JSON.stringify(appRuntimeConfig, null, 2)};
export const siteOrigin = ${JSON.stringify(siteOrigin ?? null)};
export const runtimeClientSrc = ${JSON.stringify(runtimeClientSrc ?? null)};
export const appHead = ${JSON.stringify(appHead, null, 2)};
export const appSnapshot = ${JSON.stringify(appSnapshot)};
export const routeRules = ${JSON.stringify(routeRules, null, 2)};
export const routes = [
${routeEntries}
];
export function matchRoute(pathname) {
  for (const route of routes) {
    const params = route.match(pathname);
    if (params) return { route, params };
  }
  return null;
}
export function matchServerHandler(pathname, method) {
  const requestMethod = typeof method === "string" ? method.toUpperCase() : undefined;
  for (const route of serverHandlers) {
    if (route.method && requestMethod && route.method !== requestMethod) continue;
    const params = route.match(pathname);
    if (params) return { route, params };
  }
  return null;
}
function createHandlerMatcher(pattern) {
  const parts = pattern.split("/").filter(Boolean);
  return (pathname) => {
    const trimmed = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
    const segments = trimmed === "/" ? [] : trimmed.slice(1).split("/");
    const params = {};
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      if (part.startsWith(":") && part.endsWith("*")) {
        params[part.slice(1, -1)] = safeDecode(segments.slice(index).join("/"));
        return params;
      }
      const segment = segments[index];
      if (segment === undefined || segment === "") return null;
      if (part.startsWith(":")) params[part.slice(1)] = safeDecode(segment);
      else if (safeDecode(segment) !== part) return null;
    }
    return segments.length === parts.length ? params : null;
  };
}
function safeDecode(value) {
  try {
    return value.split(/%2f/i).map(decodeURIComponent).join("%2F");
  } catch {
    return value;
  }
}
function createMatcher(pattern) {
  const names = [];
  const source = pattern === "/" ? "^/$" : "^" + pattern.split("/").map((part) => {
    if (!part) return "";
    if (part.startsWith(":") && part.endsWith("*")) {
      names.push(part.slice(1, -1));
      return "(?:/(.*))?";
    }
    if (part.startsWith(":")) {
      names.push(part.slice(1));
      return "/([^/]+)";
    }
    return "/" + part.replace(/[.*+?^${"${"}}()|[\\]\\\\]/g, "\\\\$&");
  }).join("") + "$";
  const regex = new RegExp(source);
  return (pathname) => {
    const match = regex.exec(pathname);
    if (!match) return null;
    const params = {};
    names.forEach((name, index) => {
      params[name] = decodeURIComponent(match[index + 1] ?? "");
    });
    return params;
  };
}
`;
}

function createAppHead(
  runtimeConfig: Record<string, unknown>,
  appRoot: string,
  optimizeCss: boolean,
) {
  const config = runtimeConfig as ResuxConfig;
  const head = typeof config.app === "object" && config.app && "head" in config.app
    ? config.app.head
    : {};
  const headObject = typeof head === "object" && head ? head as Record<string, unknown> : {};
  const performanceConfig = readPerformanceRuntimeConfig(config);
  const csp = readSecurityContentSecurityPolicy(config, headObject);
  const inlineCss = optimizeCss
    && performanceConfig !== null
    && performanceConfig.inlineCss !== false
    && allowsInlineStyleForCsp(csp);
  const inlineCssMaxBytes = performanceConfig && Number.isFinite(performanceConfig.inlineCssMaxBytes)
    ? Math.max(0, Math.floor(performanceConfig.inlineCssMaxBytes as number))
    : 65_536;

  const cssEntries = collectConfiguredCssEntries(
    config.css,
    appRoot,
    inlineCss ? inlineCssMaxBytes : 0,
  );
  const { links: cssLinks, styles: criticalStyles } = splitCssEntriesPreservingOrder(cssEntries);
  const configuredLinks = Array.isArray(headObject.link)
    ? headObject.link as Array<Record<string, unknown>>
    : [];
  const configuredScripts = Array.isArray(headObject.script)
    ? headObject.script as Array<Record<string, unknown>>
    : [];
  const inlineScriptAttributeAllowed = allowsInlineScriptAttributeForCsp(csp);
  const inlineScriptElementAllowed = allowsInlineScriptElementForCsp(csp);

  return {
    ...headObject,
    link: [
      ...normalizeFontLinksForCsp(
        configuredLinks,
        inlineScriptAttributeAllowed,
        inlineScriptElementAllowed,
      ),
      ...cssLinks,
    ],
    style: [
      ...criticalStyles,
      ...((Array.isArray(headObject.style)
        ? headObject.style
        : []) as Array<Record<string, unknown> | string>),
    ],
    script: inlineScriptElementAllowed
      ? configuredScripts
      : configuredScripts.filter((entry) => !isResuxFontLoaderScript(entry)),
  };
}

interface ConfiguredCssEntry {
  href: string;
  css: string | null;
}

function collectConfiguredCssEntries(
  cssConfig: unknown,
  appRoot: string,
  inlineCssMaxBytes: number,
): ConfiguredCssEntry[] {
  if (!Array.isArray(cssConfig)) {
    return [];
  }

  return cssConfig
    .map((cssEntry) => String(cssEntry ?? "").trim())
    .filter(Boolean)
    .map((href) => ({
      href,
      css: inlineCssMaxBytes > 0
        ? readInlinePublicCss(appRoot, href, inlineCssMaxBytes)
        : null,
    }));
}

function splitCssEntriesPreservingOrder(entries: ConfiguredCssEntry[]): {
  links: Array<Record<string, string>>;
  styles: Array<{ id: string; css: string }>;
} {
  const lastLinkedCssIndex = entries.reduce(
    (lastIndex, entry, index) => entry.css === null ? index : lastIndex,
    -1,
  );
  const links: Array<Record<string, string>> = [];
  const styles: Array<{ id: string; css: string }> = [];

  entries.forEach((entry, index) => {
    if (entry.css !== null && index > lastLinkedCssIndex) {
      styles.push({
        id: `resux-critical-${createHash("sha256").update(entry.href).digest("hex").slice(0, 12)}`,
        css: entry.css,
      });
      return;
    }
    links.push({ rel: "stylesheet", href: entry.href });
  });

  return { links, styles };
}

function readPerformanceRuntimeConfig(config: ResuxConfig): Record<string, unknown> | null {
  const runtime = isPlainObject(config.runtimeConfig) ? config.runtimeConfig as Record<string, unknown> : {};
  const publicConfig = isPlainObject(runtime.public) ? runtime.public as Record<string, unknown> : {};
  return isPlainObject(publicConfig.performanceModule)
    ? publicConfig.performanceModule as Record<string, unknown>
    : null;
}

// A policy that pins Resux's inline output by hash stops that output running the moment the text changes, and the
// build stays green while it happens: the browser blocks the script or style and nothing says why. The hashes are
// computed by this build, so the build is the place that can see the mismatch. A page emits one of four bootstrap
// texts, so the message names all of them, and the built-in `<style>` element, which every page carries.
function assertCspHashesMatchBuiltins(csp: string): void {
  const scriptSources = cspDirectiveSources(csp, ["script-src-elem", "script-src", "default-src"]);
  const styleSources = cspDirectiveSources(csp, ["style-src-elem", "style-src", "default-src"]);
  const pinsHashes = (sources: string[] | null): string[] => {
    if (sources === null) return [];
    // With 'unsafe-inline' or a nonce the browser ignores the hashes, so a stale one cannot break anything.
    if (sources.includes("'unsafe-inline'") || sources.some((source) => source.startsWith("'nonce-"))) return [];
    return sources.filter((source) => source.startsWith("'sha256-"));
  };

  const scriptHashes = pinsHashes(scriptSources);
  const styleHashes = pinsHashes(styleSources);
  const bootstrapHashes = getResumeBootstrapCspHashes();
  const styleHash = getBuiltinStyleCspHash();

  // One configured bootstrap hash has to match, because which variants a build emits depends on its pages. That alone
  // was enough while each variant had one text; the lazy-media scheduler made two, and a list that pins one and not the
  // other builds clean and then blocks the inline bootstrap on every page it left out. So a covered variant has to
  // bring its counterpart with it.
  if (scriptHashes.length > 0 && !scriptHashes.some((hash) => bootstrapHashes.includes(hash))) {
    throw new Error(
      "[resux] The configured Content-Security-Policy pins a script-src hash that this build does not emit for the inline "
      + `resume bootstrap, so the browser would block it and the page would never resume. Configured: ${scriptHashes.join(" ")}. `
      + `This build emits: ${bootstrapHashes.join(" ")}. `
      + "The bootstrap text changes with a framework upgrade, so compute these hashes at build time from the installed "
      + "version instead of copying them.",
    );
  }
  // Both halves of every variant the policy covers, or the pages that emit the other half are blocked. This is the
  // upgrade hazard the conditional scheduler introduced: a policy copied before it lists the media-bearing texts only.
  if (scriptHashes.length > 0) {
    const variants = getResumeBootstrapCspVariants();
    const counterpart = (variant: ResumeBootstrapCspVariant): ResumeBootstrapCspVariant | undefined =>
      variants.find((candidate) =>
        candidate.deferred === variant.deferred
        && candidate.resumeAtLoad === variant.resumeAtLoad
        && candidate.hasLazyMedia !== variant.hasLazyMedia);
    const missing: ResumeBootstrapCspVariant[] = [];
    for (const variant of variants) {
      if (!variant.hasLazyMedia || !scriptHashes.includes(variant.hash)) continue;
      const other = counterpart(variant);
      if (other && !scriptHashes.includes(other.hash)) missing.push(other);
    }
    if (missing.length > 0) {
      throw new Error(
        "[resux] The configured Content-Security-Policy pins the inline resume bootstrap's hash for a page with lazy "
        + "media but not for one without, so the browser would block the bootstrap on every page that carries no media "
        + `and those pages would never resume. Missing: ${missing.map((variant) => variant.hash).join(" ")}. `
        + `This build emits: ${bootstrapHashes.join(" ")}. `
        + "The bootstrap text changed in this release: a policy copied from an earlier version lists only the "
        + "media-bearing texts. Compute these hashes at build time from the installed version.",
      );
    }
  }
  // The built-in style element is in every page, so a policy that pins style hashes at all needs its current hash.
  if (styleHashes.length > 0 && !styleHashes.includes(styleHash)) {
    throw new Error(
      "[resux] The configured Content-Security-Policy pins a style-src hash that this build does not emit for the "
      + `built-in <style> element every page carries, so the browser would block it and the page would lose its layout `
      + `rules. Configured: ${styleHashes.join(" ")}. This build emits: ${styleHash} `
      + `(and ${getVideoStyleCspHash()} on a page that renders a video). The style text changes with a framework `
      + "upgrade, so compute this hash at build time from the installed version instead of copying it.",
    );
  }
}

function readSecurityContentSecurityPolicy(
  config: ResuxConfig,
  head: Record<string, unknown>,
): string {
  const runtime = isPlainObject(config.runtimeConfig)
    ? config.runtimeConfig as Record<string, unknown>
    : {};
  const security = isPlainObject(runtime.resuxSecurity)
    ? runtime.resuxSecurity as Record<string, unknown>
    : {};
  const configured = firstString(security.contentSecurityPolicy);
  if (configured) {
    assertCspHashesMatchBuiltins(configured);
    return configured;
  }

  const meta = Array.isArray(head.meta) ? head.meta : [];
  for (const entry of meta) {
    if (!isPlainObject(entry)) continue;
    const httpEquiv = String(entry["http-equiv"] ?? entry.httpEquiv ?? "").trim().toLowerCase();
    if (httpEquiv !== "content-security-policy") continue;
    const content = firstString(entry.content);
    if (content) {
      assertCspHashesMatchBuiltins(content);
      return content;
    }
  }
  return "";
}

function allowsInlineStyleForCsp(csp: string): boolean {
  const sources = cspDirectiveSources(csp, ["style-src-elem", "style-src", "default-src"]);
  return sources === null || sources.includes("'unsafe-inline'");
}

function allowsInlineScriptAttributeForCsp(csp: string): boolean {
  const sources = cspDirectiveSources(csp, ["script-src-attr", "script-src", "default-src"]);
  return sources === null || sources.includes("'unsafe-inline'");
}

function allowsInlineScriptElementForCsp(csp: string): boolean {
  const sources = cspDirectiveSources(csp, ["script-src-elem", "script-src", "default-src"]);
  return sources === null || sources.includes("'unsafe-inline'");
}

function normalizeFontLinksForCsp(
  links: Array<Record<string, unknown>>,
  inlineScriptAttributeAllowed: boolean,
  inlineScriptElementAllowed: boolean,
): Array<Record<string, unknown>> {
  return links.map((link) => {
    const next = { ...link };
    const needsInlineAttribute = next["data-resux-font-async"] === "true";
    const needsInlineScript = next["data-resux-font-lazy"] === "true";
    if (
      (needsInlineAttribute && !inlineScriptAttributeAllowed)
      || (needsInlineScript && !inlineScriptElementAllowed)
    ) {
      delete next.media;
      delete next.onload;
      delete next["data-resux-font-async"];
      delete next["data-resux-font-lazy"];
    }
    return next;
  });
}

function isResuxFontLoaderScript(entry: Record<string, unknown>): boolean {
  return entry["data-resux-font-loader"] === "true";
}

function readInlinePublicCss(appRoot: string, href: string, maxBytes: number): string | null {
  if (
    maxBytes <= 0
    || !href.startsWith("/")
    || href.startsWith("//")
    || href.includes("..")
    || /^[a-z][a-z0-9+.-]*:/i.test(href)
  ) {
    return null;
  }

  const pathname = href.split(/[?#]/, 1)[0];
  if (!pathname.toLowerCase().endsWith(".css")) {
    return null;
  }

  const publicRoot = path.resolve(appRoot, "public");
  const staticRoot = path.resolve(appRoot, "static");
  const relativePath = pathname.replace(/^[/\\]+/, "");
  const candidates = [
    { root: publicRoot, candidate: path.resolve(publicRoot, relativePath) },
    { root: staticRoot, candidate: path.resolve(staticRoot, relativePath) },
  ];

  for (const { root, candidate } of candidates) {
    if (!isPathWithinBoundary(root, candidate) || !existsSync(candidate)) {
      continue;
    }
    const css = ts.sys.readFile(candidate);
    if (
      typeof css !== "string"
      || Buffer.byteLength(css, "utf8") > maxBytes
      || hasRelativeCssReferences(css)
    ) {
      continue;
    }
    return css;
  }

  return null;
}

function hasRelativeCssReferences(css: string): boolean {
  const urlPattern = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"']+))\s*\)/gi;
  for (const match of css.matchAll(urlPattern)) {
    const value = String(match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (isRelativeCssReference(value)) {
      return true;
    }
  }

  const importPattern = /@import\s+(?:url\(\s*)?(?:"([^"]*)"|'([^']*)'|([^\s;)]+))/gi;
  for (const match of css.matchAll(importPattern)) {
    const value = String(match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (isRelativeCssReference(value)) {
      return true;
    }
  }
  return false;
}

function isRelativeCssReference(value: string): boolean {
  if (!value || value.startsWith("/") || value.startsWith("#") || value.startsWith("//")) {
    return false;
  }
  return !/^(?:data|blob|https?):/i.test(value);
}

function scanRuntimeConfigForSecrets(config: Record<string, unknown>, halalConfig: any): void {
  const publicConfig = config.public as Record<string, unknown> | undefined;
  if (!publicConfig || typeof publicConfig !== "object") {
    return;
  }

  const isStrict = halalConfig?.strict === true;
  const unsafeKeys = ["SECRET", "TOKEN", "PASSWORD", "PRIVATE", "DATABASE", "KEY"];
  const secretValuePatterns = [
    /^[a-f0-9]{32,128}$/i,
    /ey[a-zA-Z0-9_-]{15,}\.ey[a-zA-Z0-9_-]{15,}\.[a-zA-Z0-9_-]{15,}/,
    /sk_live_[0-9a-zA-Z]{24}/,
    /AIzaSy[0-9a-zA-Z_-]{33}/,
    /amzn\.mws\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i,
    /https?:\/\/[^/]+:[^/]+@/
  ];

  const report = (msg: string): void => {
    if (isStrict) {
      throw new Error(msg);
    }
    console.warn(`\x1b[33m${msg}\x1b[0m`);
  };
  const seen = new WeakSet<object>();

  // Scan nested objects and arrays at any depth: a secret under
  // `public.api.credentials` reaches the client exactly like a top-level one.
  const scan = (value: unknown, pathLabel: string, keyName: string | null): void => {
    // `ui.tokens` is the design-token map the resuxjs/ui module always publishes (an empty object when none are
    // set). The name matches "TOKEN" but it holds theme values, so that one path, and only while it is an object,
    // skips the key-name check. Its children are still scanned by name and by value, and the same name anywhere
    // else, or holding a string, is still reported.
    const isUiDesignTokens = pathLabel === "ui.tokens"
      && value !== null
      && typeof value === "object"
      && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
    if (keyName !== null && !isUiDesignTokens) {
      const upperKey = keyName.toUpperCase();
      if (unsafeKeys.some(unsafe => upperKey.includes(unsafe))) {
        report(`[resux-safety] Unsafe key name "${pathLabel}" found in public runtimeConfig. Do not expose secrets to the client.`);
      }
    }

    if (typeof value === "string") {
      if (secretValuePatterns.some(pattern => pattern.test(value))) {
        report(`[resux-safety] Value of public runtimeConfig key "${pathLabel}" looks like a private credential or API secret. Do not expose secrets to the client.`);
      }
      return;
    }

    if (value && typeof value === "object") {
      if (seen.has(value)) {
        return;
      }
      seen.add(value);
      if (Array.isArray(value)) {
        value.forEach((item, index) => scan(item, `${pathLabel}[${index}]`, null));
        return;
      }
      for (const [childKey, childValue] of Object.entries(value)) {
        scan(childValue, `${pathLabel}.${childKey}`, childKey);
      }
    }
  };

  for (const [key, value] of Object.entries(publicConfig)) {
    scan(value, key, key);
  }
}

function createRuntimeConfig(config: Record<string, unknown>): Record<string, unknown> {
  const runtimeConfig = (config as ResuxConfig).runtimeConfig;
  const packagesConfig = isPlainObject((config as ResuxConfig).packages)
    ? (config as ResuxConfig).packages as Record<string, unknown>
    : null;
  const videoConfig = isPlainObject((config as ResuxConfig).video)
    ? (config as ResuxConfig).video as Record<string, unknown>
    : null;
  // The media reference documents the image defaults at the top level of resux.config.ts. They were only ever read from
  // runtimeConfig.public.image, so the documented placement was inert; hoisting it here makes both placements work, and
  // a project that sets both keeps the public value, which is the more specific of the two.
  const imageConfig = isPlainObject((config as ResuxConfig).image)
    ? (config as ResuxConfig).image as Record<string, unknown>
    : null;
  const routerConfig = isPlainObject(config.router)
    ? config.router
    : null;
  const publicConfig = (runtimeConfig?.public && typeof runtimeConfig.public === "object" && !Array.isArray(runtimeConfig.public))
    ? runtimeConfig.public as Record<string, unknown>
    : {};
  const appRuntimeConfig = {
    ...(runtimeConfig ?? {}),
    public: {
      ...publicConfig,
      ...(packagesConfig ? { packages: packagesConfig } : {}),
      ...(videoConfig ? { video: videoConfig } : {}),
      ...(imageConfig || isPlainObject(publicConfig.image)
        ? {
            image: {
              ...(imageConfig ?? {}),
              ...(isPlainObject(publicConfig.image) ? publicConfig.image as Record<string, unknown> : {})
            }
          }
        : {}),
      ...(routerConfig ? { router: routerConfig } : {}),
    }
  };

  const halalConfig = (config as any).halalAI;
  // Scan only the user's own public config; framework-injected sections
  // (packages, video, router) are not user-provided secrets.
  scanRuntimeConfigForSecrets({ ...appRuntimeConfig, public: publicConfig }, halalConfig);

  return appRuntimeConfig;
}

function createRouteRules(config: Record<string, unknown>): Record<string, RouteRuleConfig> {
  const routeRules = (config as ResuxConfig).routeRules;

  if (!routeRules || typeof routeRules !== "object" || Array.isArray(routeRules)) {
    return {};
  }

  const normalized: Record<string, RouteRuleConfig> = {};

  for (const [routePath, rule] of Object.entries(routeRules)) {
    if (!routePath.startsWith("/") || !rule || typeof rule !== "object" || Array.isArray(rule)) {
      continue;
    }

    const routeRule = rule as RouteRuleConfig;
    normalized[routePath] = {
      ...(routeRule.headers && typeof routeRule.headers === "object" ? { headers: normalizeStringRecord(routeRule.headers) } : {}),
      ...(typeof routeRule.redirect === "string" || isRedirectObject(routeRule.redirect)
        ? { redirect: routeRule.redirect }
        : {}),
      ...(isStatusCode(routeRule.statusCode) ? { statusCode: routeRule.statusCode } : {}),
      ...(normalizeCacheRule(routeRule.cache) !== undefined ? { cache: normalizeCacheRule(routeRule.cache) } : {}),
      ...(normalizeCorsRule(routeRule.cors) !== undefined ? { cors: normalizeCorsRule(routeRule.cors) } : {}),
      ...(routeRule.halalScanBody === true ? { halalScanBody: true } : {})
    };
  }

  return normalized;
}

function isStatusCode(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599;
}

function normalizeCacheRule(value: RouteRuleConfig["cache"]): RouteRuleConfig["cache"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (value === false || typeof value === "string") {
    return value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  const cache: { maxAge?: number; swr?: number } = {};
  if (Number.isFinite(value.maxAge) && value.maxAge! >= 0) {
    cache.maxAge = Math.floor(value.maxAge!);
  }
  if (Number.isFinite(value.swr) && value.swr! >= 0) {
    cache.swr = Math.floor(value.swr!);
  }
  return Object.keys(cache).length > 0 ? cache : undefined;
}

function normalizeCorsRule(value: RouteRuleConfig["cors"]): RouteRuleConfig["cors"] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }

  return {
    ...(typeof value.origin === "string" ? { origin: value.origin } : {}),
    ...(Array.isArray(value.methods) ? { methods: value.methods.map(String) } : {}),
    ...(Array.isArray(value.headers) ? { headers: value.headers.map(String) } : {}),
    ...(typeof value.credentials === "boolean" ? { credentials: value.credentials } : {})
  };
}

function normalizeStringRecord(record: Record<string, unknown>): Record<string, string> {
  const output: Record<string, string> = {};

  for (const [key, value] of Object.entries(record)) {
    if (value !== undefined && value !== null) {
      output[key] = String(value);
    }
  }

  return output;
}

function isRedirectObject(value: unknown): value is { to: string; statusCode?: number } {
  return Boolean(
    value
      && typeof value === "object"
      && !Array.isArray(value)
      && typeof (value as { to?: unknown }).to === "string"
  );
}

/**
 * `definePageMeta({ layout: "dashbord" })` compiles, builds and serves, and the page renders bare - which is also what
 * `layout: false` asks for, so nothing about the result says whether the page chose that or lost its layout to a typo.
 * The layouts are discovered before the pages are compiled, so a static name is decidable at build.
 */
function assertKnownLayoutNames(compiled: CompiledComponent[], layoutNames: ReadonlySet<string>): void {
  const listed = layoutNames.size > 0 ? [...layoutNames].sort(compareStrings).join(", ") : "none";
  for (const component of compiled) {
    const layout = component.meta?.layout;
    if (typeof layout !== "string" || layout.trim().length === 0 || layoutNames.has(kebabCase(layout.trim()))) {
      continue;
    }
    throw new ResuxCompileError(
      `${component.file}: definePageMeta({ layout: "${layout}" }) names a layout that does not exist. `
      + `Layouts are the files under layouts/ and are named after them. Available: ${listed}. `
      + `Use layout: false if the page should render without one.`,
    );
  }
}

/**
 * `definePageMeta({ middleware: "authh" })` used to build, serve 200 and run no guard: the name resolved to nothing and
 * the route went ahead with the global middleware only. A guard that silently does not run is the worst version of this
 * class, and the names are static - definePageMeta takes JSON-like literals only - so the build can refuse it.
 */
function assertKnownRouteMiddleware(compiled: CompiledComponent[], names: ReadonlySet<string>): void {
  const listed = names.size > 0 ? [...names].sort(compareStrings).join(", ") : "none";
  for (const component of compiled) {
    const configured = component.meta?.middleware;
    let requested: unknown[] = [];
    if (Array.isArray(configured)) {
      requested = configured;
    } else if (configured) {
      requested = [configured];
    }
    for (const name of requested) {
      if (typeof name !== "string" || names.has(kebabCase(name))) {
        continue;
      }
      throw new ResuxCompileError(
        `${component.file}: definePageMeta({ middleware: "${name}" }) names a middleware that does not exist. `
        + `Middleware are the files under middleware/ and are named after them, kebab-folded. Available: ${listed}.`,
      );
    }
  }
}

function layoutNameFromFile(file: string): string {
  return kebabCase(path.basename(file, ".vue"));
}

function supportFileMode(file: string): "all" | "server" | "client" {
  if (file.includes(".client.")) {
    return "client";
  }
  if (file.includes(".server.")) {
    return "server";
  }
  return "all";
}

function supportFileBaseName(file: string): string {
  const extensionStripped = path.basename(file).replace(/\.[cm]?[tj]s$/, "");
  return trimSupportFileSuffixes(extensionStripped);
}

// A plugin is a function the runtime calls with the app. An object export (the shape people reach for first,
// defineResuxPlugin({ name, setup })) only fails later, at render time, with "plugin is not a function" and no
// file named. Refuse it at build time and say which file it is and which form works.
function assertPluginExportShape(file: string, root: string): void {
  const source = ts.sys.readFile(file);
  if (!source) return;
  const scriptKind = /\.[cm]?tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind);
  let exported: ts.Expression | undefined;
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      exported = statement.expression;
      break;
    }
  }
  if (!exported) return;
  let shape: string | null = null;
  if (ts.isObjectLiteralExpression(exported)) {
    shape = "an object";
  } else if (ts.isCallExpression(exported) && exported.arguments[0] && ts.isObjectLiteralExpression(exported.arguments[0]!)) {
    shape = `an object passed to ${exported.expression.getText(sourceFile)}`;
  }
  if (!shape) return;
  const relative = normalizePath(path.relative(root, file));
  throw new Error(
    `Resux plugin ${relative} exports ${shape}, so the app would fail at render time with "plugin is not a function". `
    + "defineResuxPlugin expects a function that receives the app: export default defineResuxPlugin((app) => { ... })."
  );
}

function compilePluginFile(file: string, index: number, outDir: string, cacheBust?: string): CompiledPlugin {
  const mode = supportFileMode(file);
  return {
    id: `p${index}`,
    file,
    mode,
    serverSource: transpileSupportModule(file, {
      prefix: `import { defineResuxPlugin } from "resuxjs/runtime";\nconst defineNuxtPlugin = defineResuxPlugin;\n`,
      autoImports: [{
        from: "resuxjs/runtime",
        names: SUPPORT_CLIENT_RUNTIME_HELPERS,
      }],
      userImports: { outDir, cacheBust, supportDir: "resux-plugins" },
      // A client-only module's server source is compiled but never served: refusing a browser-only suffix there would
      // name a file the message itself sends people to.
      rejectsUnsupportedAssetQueries: mode !== "client",
    }),
    clientSource: transpileSupportModule(file, {
      prefix: `import { defineResuxPlugin } from "/__resux/runtime-client.mjs";\nconst defineNuxtPlugin = defineResuxPlugin;\n`,
      autoImports: [{
        from: "/__resux/runtime-client.mjs",
        names: SUPPORT_CLIENT_RUNTIME_HELPERS,
      }],
      rewriteImports: {
        "resuxjs": "/__resux/runtime-client.mjs",
        "resuxjs/runtime": "/__resux/runtime-client.mjs",
      },
    })
  };
}

function compileMiddlewareFile(file: string, index: number, outDir: string, cacheBust?: string): CompiledMiddleware {
  const baseName = supportFileBaseName(file);
  const mode = supportFileMode(file);
  const global = /\.global(?:\.(?:client|server))?\.[cm]?[tj]s$/.test(file);

  return {
    id: `w${index}`,
    name: kebabCase(baseName),
    file,
    mode,
    global,
    serverSource: transpileSupportModule(file, {
      prefix: `import { defineResuxRouteMiddleware, navigateTo, abortNavigation } from "resuxjs/runtime";\n`,
      userImports: { outDir, cacheBust, supportDir: "resux-middleware" },
      rejectsUnsupportedAssetQueries: mode !== "client",
    }),
    clientSource: transpileSupportModule(
      file,
      `import { defineResuxRouteMiddleware, defineClientRouteRedirect as navigateTo, defineClientRouteAbort as abortNavigation } from "/__resux/runtime-client.mjs";\n`
    )
  };
}

// The globals a generated handler bundle provides. Kept beside the import prefixes below
// so the diagnostic and the actual bundle cannot drift apart unnoticed.
const SERVER_HANDLER_PROVIDED_GLOBALS = [
  "defineEventHandler",
  "eventHandler",
  "readBody",
  "getQuery",
  "setHeader",
  "getRouterParam",
  "setResponseStatus",
  "createError",
  "useRuntimeConfig",
];

const SERVER_MIDDLEWARE_PROVIDED_GLOBALS = [
  "defineServerMiddleware",
  "defineEventHandler",
  "eventHandler",
  "readBody",
  "getQuery",
  "setHeader",
  "getRouterParam",
  "setResponseStatus",
  "createError",
  "useRuntimeConfig",
];

function warnHandlerHelperGlobals(file: string, root: string, provided: string[], serverUtils: ServerUtilExports[]): void {
  const source = ts.sys.readFile(file);
  if (!source) {
    return;
  }
  const utilNames = serverUtils.flatMap((entry) => entry.names);
  warnUnsupportedHelperGlobals({
    file,
    source,
    provided: [...provided, ...utilNames],
    declared: collectSupportModuleTopLevelBindings(file, source),
    // The app's own h3, not whatever install happens to sit under the directory the build was started from: the
    // candidate names are the h3 the app's handlers see at request time.
    h3Names: collectH3ExportNames(root),
  });
}

function compileServerMiddlewareFile(file: string, index: number, root: string, outDir: string, cacheBust?: string, serverUtils: ServerUtilExports[] = []): CompiledServerMiddleware {
  warnHandlerHelperGlobals(file, root, SERVER_MIDDLEWARE_PROVIDED_GLOBALS, serverUtils);
  return {
    id: `s${index}`,
    file,
    source: transpileSupportModule(file, {
      prefix: `import { defineServerMiddleware, defineEventHandler, eventHandler, readBody, getQuery, setHeader, getRouterParam, setResponseStatus, useRuntimeConfig } from "resuxjs/runtime";\n`,
      userImports: { outDir, cacheBust, supportDir: "request-middleware" },
      rejectsUnsupportedAssetQueries: true,
      serverUtils,
      autoImports: [{ from: "resuxjs/runtime", names: ["createError"] }],
    })
  };
}

function compileServerHandlerFile(file: string, index: number, root: string, routePath: string, outDir: string, cacheBust?: string, method?: string, serverUtils: ServerUtilExports[] = []): ServerHandlerRecord {
  warnHandlerHelperGlobals(file, root, SERVER_HANDLER_PROVIDED_GLOBALS, serverUtils);
  const params = collectRouteParams(routePath);

  return {
    id: `h${index}`,
    path: routePath,
    ...(method ? { method } : {}),
    file,
    params,
    source: transpileSupportModule(file, {
      prefix: `import { defineEventHandler, eventHandler, readBody, getQuery, setHeader, getRouterParam, setResponseStatus, useRuntimeConfig } from "resuxjs/runtime";\n`,
      userImports: { outDir, cacheBust, supportDir: "handlers" },
      rejectsUnsupportedAssetQueries: true,
      serverUtils,
      autoImports: [{ from: "resuxjs/runtime", names: ["createError"] }],
    })
  };
}

function transpileSupportModule(file: string, input: string | SupportModuleTranspileOptions = ""): string {
  const source = ts.sys.readFile(file) ?? "";
  const options: SupportModuleTranspileOptions = typeof input === "string"
    ? { prefix: input }
    : input;
  if (options.rejectsUnsupportedAssetQueries) {
    assertNoUnsupportedAssetQueries(file, source);
  }
  const withServerUtils = `${createServerUtilsImportLines(file, source, options.serverUtils ?? [])}${source}`;
  const rewrittenSource = options.userImports
    ? rewriteSupportModuleUserImports(rewriteSupportModuleImports(withServerUtils, options.rewriteImports), file, options.userImports)
    : rewriteSupportModuleImports(withServerUtils, options.rewriteImports);
  const autoImportPrefix = createSupportModuleAutoImportPrefix(file, rewrittenSource, options.autoImports ?? []);
  return ts.transpileModule(`${options.prefix ?? ""}${autoImportPrefix}${rewrittenSource}`, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove
    }
  }).outputText;
}

// server/utils exports are auto-imported into server handlers and server middleware only. The import is a normal
// relative import, so the usual user-import rewrite compiles the util file and its own imports into the build output.
async function collectServerUtilExports(root: string): Promise<ServerUtilExports[]> {
  const entries: ServerUtilExports[] = [];
  for (const file of await discoverSupportTsFiles(root, path.join("server", "utils"))) {
    const names = collectNamedExportsFromSource(file, await readFile(file, "utf8"));
    if (names.length > 0) {
      entries.push({ file, names });
    }
  }
  return entries;
}

function createServerUtilsImportLines(file: string, source: string, serverUtils: ServerUtilExports[]): string {
  if (!serverUtils.length) {
    return "";
  }
  const declared = collectSupportModuleTopLevelBindings(file, source);
  const taken = new Set<string>();
  const lines: string[] = [];
  for (const entry of serverUtils) {
    const names = entry.names.filter((name) => {
      if (declared.has(name) || taken.has(name) || !new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(source)) {
        return false;
      }
      taken.add(name);
      return true;
    });
    if (names.length > 0) {
      const specifier = relativeImportPath(path.dirname(file), entry.file.replace(/\.[cm]?[tj]s$/, ""));
      lines.push(`import { ${names.join(", ")} } from ${JSON.stringify(specifier)};`);
    }
  }
  return lines.length ? `${lines.join(" ")} ` : "";
}

const USER_MODULE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

// A server file may import a .json file only when the Halal content scanner reads it in full (it sits in one of the
// bundled source folders). The file is copied into the build output and the import keeps a JSON import attribute.
function stageScannedJsonImport(resolved: string, projectRoot: string, buildOutDir: string): string {
  const relativePath = projectRelativePath(projectRoot, resolved);
  const target = path.join(buildOutDir, "server", "imported-data", relativePath);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, readFileSync(resolved));
  return target;
}

function jsonImportAttribute(statement: ts.Statement): string {
  return (statement as ts.ImportDeclaration | ts.ExportDeclaration).attributes ? "" : ' with { type: "json" }';
}

// Server handlers, server middleware and server plugins are written to .resux/server/<supportDir>/, so a relative
// import in them no longer points at the project file. Compile the imported project files into the build output
// (the same way component scripts do) and point the import at the compiled copy.
function rewriteSupportModuleUserImports(
  source: string,
  file: string,
  options: { outDir: string; supportDir: string; cacheBust?: string },
): string {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const projectRoot = findProjectRoot(file);
  const buildOutDir = path.resolve(options.outDir);
  const supportOutDir = path.join(buildOutDir, "server", options.supportDir);
  const replacements: Array<{ start: number; end: number; replacement: string }> = [];

  for (const statement of sourceFile.statements) {
    const specifier = (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) ? statement.moduleSpecifier : undefined;
    if (!specifier || !ts.isStringLiteral(specifier)) {
      continue;
    }
    const importPath = specifier.text;
    const isAlias = importPath.startsWith("@/") || importPath.startsWith("~/");
    if (!importPath.startsWith(".") && !isAlias) {
      continue;
    }
    const absolute = isAlias
      ? path.resolve(projectRoot, importPath.slice(2))
      : path.resolve(path.dirname(file), importPath);
    const resolved = resolveFileExtension(absolute);
    if (!existsSync(resolved)) {
      continue;
    }
    const resolvedExtension = path.extname(resolved).toLowerCase();
    if (resolvedExtension === ".json" && statSync(resolved).isFile()) {
      if (!isHalalScannedJsonFile(projectRoot, resolved)) {
        throw new Error(
          `${path.relative(projectRoot, file).replace(/\\/g, "/")} imports "${importPath}", a .json file that Halal Core does not scan. Server files can import a .json file only from inside pages, components, layouts, server, plugins, middleware, islands, composables, utils or shared (not through a symlink or a node_modules folder). Move the file into one of those folders.`,
        );
      }
      const staged = stageScannedJsonImport(resolved, projectRoot, buildOutDir);
      replacements.push({
        start: specifier.getStart(sourceFile),
        end: specifier.getEnd(),
        replacement: `${JSON.stringify(relativeImportPath(supportOutDir, staged))}${jsonImportAttribute(statement)}`,
      });
      continue;
    }
    if (!USER_MODULE_EXTENSIONS.has(resolvedExtension)) {
      if (statSync(resolved).isFile()) {
        throw new Error(
          `${path.relative(projectRoot, file).replace(/\\/g, "/")} imports "${importPath}", a ${resolvedExtension} file. Server handlers, server middleware and server plugins can only import project files ending in .ts, .tsx, .js or .jsx. Move the data into a .ts module (for example export default { ... }) or read the file at runtime.`,
        );
      }
      continue;
    }
    const compiled = ensureCompiledUserModule(resolved, projectRoot, buildOutDir, undefined, options.cacheBust);
    replacements.push({
      start: specifier.getStart(sourceFile),
      end: specifier.getEnd(),
      replacement: JSON.stringify(options.cacheBust ? `${relativeImportPath(supportOutDir, compiled)}?t=${options.cacheBust}` : relativeImportPath(supportOutDir, compiled)),
    });
  }

  replacements.sort((a, b) => b.start - a.start);
  let output = source;
  for (const entry of replacements) {
    output = output.slice(0, entry.start) + entry.replacement + output.slice(entry.end);
  }
  return output;
}

function rewriteSupportModuleImports(source: string, rewrites?: Record<string, string>): string {
  if (!rewrites || Object.keys(rewrites).length === 0) {
    return source;
  }
  let output = source;
  for (const [from, to] of Object.entries(rewrites)) {
    if (!from || !to || from === to) {
      continue;
    }
    const escapedFrom = escapeRegExp(from);
    output = output.replace(
      new RegExp(`(\\bfrom\\s+["'])${escapedFrom}(["'])`, "g"),
      `$1${to}$2`,
    );
    output = output.replace(
      new RegExp(`(\\bimport\\s*\\(\\s*["'])${escapedFrom}(["']\\s*\\))`, "g"),
      `$1${to}$2`,
    );
  }
  return output;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function createSupportModuleAutoImportPrefix(
  file: string,
  source: string,
  autoImports: Array<{ from: string; names: readonly string[] }>,
): string {
  if (!autoImports.length) {
    return "";
  }

  const declared = collectSupportModuleTopLevelBindings(file, source);
  const lines: string[] = [];

  for (const entry of autoImports) {
    const seen = new Set<string>();
    const names: string[] = [];

    for (const name of entry.names) {
      if (seen.has(name) || declared.has(name)) {
        continue;
      }
      seen.add(name);
      const pattern = new RegExp(`\\b${name}\\b`);
      if (!pattern.test(source)) {
        continue;
      }
      names.push(name);
    }

    if (names.length > 0) {
      lines.push(`import { ${names.join(", ")} } from ${JSON.stringify(entry.from)};`);
    }
  }

  if (!lines.length) {
    return "";
  }

  return `${lines.join("\n")}\n`;
}

// composables/, utils/ and shared/ are declared as globals by the generated import declarations, so a component that
// uses one without importing it must get the import from the compiler. Names the component declares itself, and names
// that collide with the runtime setup globals, are left alone.
// A project export whose name is also a runtime setup global is skipped: the built-in wins. Without a warning the page
// builds and renders while the project's own export is never called, so the build names both sides of the collision.
function warnAboutRuntimeBuiltinCollisions(autoImports: Array<{ from: string; name: string }>): void {
  const runtimeNames = new Set<string>(COMPONENT_SETUP_GLOBALS as readonly string[]);
  const reported = new Set<string>();
  for (const entry of autoImports) {
    if (!runtimeNames.has(entry.name) || reported.has(entry.name)) {
      continue;
    }
    reported.add(entry.name);
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(
        `[resux] Warning: ${entry.from} exports "${entry.name}", which collides with the runtime built-in "${entry.name}". The built-in wins and the export is not auto-imported; import it explicitly to use your own.`,
      );
    }
  }
}

function withAutoImportedNames(
  script: string,
  file: string,
  autoImports: Array<{ from: string; name: string }>,
  templateSource = "",
): string {
  // A component with no <script setup> block still renders a template, and the template can name an auto-imported
  // export. Returning early on an empty script left those names unresolved: a value rendered as an empty span and a
  // call threw at render time.
  if (autoImports.length === 0) {
    return script;
  }
  const projectRoot = findProjectRoot(file);
  const declared = collectSupportModuleTopLevelBindings(file, script);
  const runtimeNames = new Set<string>(COMPONENT_SETUP_GLOBALS as readonly string[]);
  const taken = new Set<string>();
  const lines: string[] = [];
  for (const entry of autoImports) {
    const name = entry.name;
    if (declared.has(name) || taken.has(name) || runtimeNames.has(name)) {
      continue;
    }
    const usage = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}(?![\\w$])`);
    if (!usage.test(script) && !usage.test(templateSource)) {
      continue;
    }
    const absolute = path.resolve(projectRoot, entry.from).replace(/\.[cm]?[tj]s$/, "");
    lines.push(`import { ${name} } from ${JSON.stringify(relativeImportPath(path.dirname(file), absolute))};`);
    taken.add(name);
  }
  return lines.length ? `${lines.join("\n")}\n${script}` : script;
}

function collectSupportModuleTopLevelBindings(file: string, source: string): Set<string> {
  const bindings = new Set<string>();
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) {
        continue;
      }
      if (clause.name) {
        bindings.add(clause.name.text);
      }
      if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
          bindings.add(clause.namedBindings.name.text);
        } else {
          for (const element of clause.namedBindings.elements) {
            if (!element.isTypeOnly) {
              bindings.add(element.name.text);
            }
          }
        }
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of collectBindingNames(declaration.name)) {
          bindings.add(name);
        }
      }
      continue;
    }

    if (ts.isFunctionDeclaration(statement) && statement.name) {
      bindings.add(statement.name.text);
      continue;
    }

    if (ts.isClassDeclaration(statement) && statement.name) {
      bindings.add(statement.name.text);
      continue;
    }

    if (ts.isEnumDeclaration(statement)) {
      bindings.add(statement.name.text);
      continue;
    }

    if (ts.isTypeAliasDeclaration(statement)) {
      bindings.add(statement.name.text);
      continue;
    }

    if (ts.isInterfaceDeclaration(statement)) {
      bindings.add(statement.name.text);
      continue;
    }
  }

  return bindings;
}

interface RuntimeConfigReadResult {
  config: Record<string, unknown>;
  moduleContainer: ResuxModuleContainer;
}

async function readRuntimeConfig(root: string, outDir: string, hooks: ResuxHooks): Promise<RuntimeConfigReadResult> {
  const moduleContainer = new ResuxModuleContainer();
  const candidates = [
    "resux.config.ts",
    "resux.config.mjs",
    "resux.config.js"
  ];

  for (const candidate of candidates) {
    const file = await optionalFile(path.join(root, candidate));
    if (!file) {
      continue;
    }

    const source = normalizeConfigHelpers(await readFile(file, "utf8"));
    const outputFile = path.join(outDir, "server", "config.mjs");
    const compiled = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022
      }
    }).outputText;
    await writeFile(outputFile, compiled, "utf8");
    const imported = await import(`${pathToFileURL(outputFile).href}?t=${Date.now()}`);
    const config = (imported.default ?? {}) as ResuxConfig;
    Object.assign(config, createResux({ rootDir: root, buildDir: outDir, config, deferUnknownKeyWarning: true }).options);
    const context = moduleContainer.createContext(config, root, outDir, hooks);
    const claimedConfigKeys = await applyConfiguredModules(config, root, outDir, context);
    // After the claim path, so a module that names the key itself is exempt, and before the warning, which would
    // otherwise tell the reader to ignore the key: the warning stays for keys no built-in module names. Deliberately
    // not sharing that warning's once-per-process dedupe - a build error has to fail every build, including a
    // watch-mode rebuild.
    assertNoMisplacedModuleKeys(config as Record<string, unknown>, claimedConfigKeys);
    // After the claim path too: a key its own module claims is applied and has nothing to warn about.
    warnOnUnlistedModuleKeys(config as Record<string, unknown>, claimedConfigKeys);
    warnOnUnknownConfigKeys(config as Record<string, unknown>, claimedConfigKeys);
    delete config.modules;
    // A deployment has neither resux.config nor resux.halal.config, so the policy it enforces is whatever this file
    // carries. The dedicated halal file is not part of the config module, so its policy is folded in here; without it a
    // project that keeps its policy there would ship a site that scans on the defaults.
    const halalPolicy = await loadProjectPolicy(root);
    if (halalPolicy.halalAI !== undefined) {
      config.halalAI = halalPolicy.halalAI;
    }
    if (halalPolicy.projectType !== undefined) {
      config.projectType = halalPolicy.projectType;
    }
    await writeFile(outputFile, `export default ${JSON.stringify(config, null, 2)};`, "utf8");
    return { config, moduleContainer };
  }

  // A project can keep its whole policy in resux.halal.config and have no main config at all. The deployment still
  // needs a compiled copy to read, so one is written with the halal policy folded in and nothing else.
  const emptyConfig = createResux({ rootDir: root, buildDir: outDir, config: {} }).options;
  const halalOnlyPolicy = await loadProjectPolicy(root);
  if (halalOnlyPolicy.halalAI !== undefined || halalOnlyPolicy.projectType !== undefined) {
    if (halalOnlyPolicy.halalAI !== undefined) {
      (emptyConfig as Record<string, unknown>).halalAI = halalOnlyPolicy.halalAI;
    }
    if (halalOnlyPolicy.projectType !== undefined) {
      (emptyConfig as Record<string, unknown>).projectType = halalOnlyPolicy.projectType;
    }
    const outputFile = path.join(outDir, "server", "config.mjs");
    await writeFile(outputFile, `export default ${JSON.stringify(emptyConfig, null, 2)};`, "utf8");
  }
  return { config: emptyConfig, moduleContainer };
}

function normalizeConfigHelpers(source: string): string {
  return source
    .replace(/\bdefineResuxConfig\s*\(/g, "(")
    .replace(/\bdefineResuxModule\s*\(/g, "(");
}

async function applyConfiguredModules(
  config: ResuxConfig,
  root: string,
  outDir: string,
  context: ResuxModuleContext
): Promise<string[]> {
  const modules = Array.isArray(config.modules) ? config.modules : [];
  const claimedConfigKeys: string[] = [];

  for (const moduleEntry of modules) {
    const { module, options, configKey } = await resolveModuleEntry(moduleEntry, config, root, outDir);
    if (configKey) {
      claimedConfigKeys.push(configKey);
    }
    const setup = getModuleSetup(module);
    await Promise.resolve(withResuxKitContext(context, () => setup(createModuleOptions(module, options), context)));
  }

  return claimedConfigKeys;
}

function deepMerge<T extends Record<string, unknown>>(base: T, next: Record<string, unknown>): T {
  const output = { ...base } as Record<string, unknown>;

  for (const [key, value] of Object.entries(next)) {
    const current = output[key];
    output[key] = isPlainObject(current) && isPlainObject(value)
      ? deepMerge(current, value)
      : value;
  }

  return output as T;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/**
 * A module may name the top-level config key that holds its options through `meta.configKey`. A plain entry then reads
 * that key, and a tuple keeps working: the key and the tuple are merged shallowly with the tuple winning on a collision,
 * so an option a project writes next to the module is the one that takes effect.
 */
function readModuleConfigKey(module: unknown): string | null {
  if (!isPlainObject(module) || !isPlainObject(module.meta)) {
    return null;
  }

  const key = module.meta.configKey;
  return typeof key === "string" && key.trim().length > 0 ? key.trim() : null;
}

async function resolveModuleEntry(
  entry: unknown,
  config: ResuxConfig,
  root: string,
  outDir: string
): Promise<{ module: unknown; options: unknown; configKey: string | null }> {
  const tupleOptions = Array.isArray(entry) ? entry[1] : undefined;
  const module = await loadModule(Array.isArray(entry) ? entry[0] : entry, root, outDir);
  const configKey = readModuleConfigKey(module);
  const fromConfig = configKey ? (config as Record<string, unknown>)[configKey] : undefined;
  const base = isPlainObject(fromConfig) ? fromConfig : {};
  const explicit = isPlainObject(tupleOptions) ? tupleOptions : {};

  return {
    module,
    configKey,
    options: tupleOptions === undefined ? (isPlainObject(fromConfig) ? fromConfig : {}) : { ...base, ...explicit }
  };
}

async function loadModule(module: unknown, root: string, outDir: string): Promise<unknown> {
  if (typeof module === "function" || isPlainObject(module)) {
    return module;
  }

  if (typeof module !== "string") {
    throw new Error("Resux modules must be functions, module objects, module specifiers, or [module, options] tuples.");
  }

  const builtin = resolveBuiltinModule(module);
  if (builtin) {
    return builtin;
  }

  const resolved = resolveModuleSpecifier(module, root);
  const imported = await import(`${await moduleImportUrl(resolved, outDir)}?t=${Date.now()}`);
  return imported.default ?? imported;
}

function getModuleSetup(module: unknown): ResuxModuleSetup {
  if (typeof module === "function") {
    return module as ResuxModuleSetup;
  }

  if (isPlainObject(module) && typeof module.setup === "function") {
    return module.setup as ResuxModuleSetup;
  }

  throw new Error("Resux modules must export a setup function or defineResuxModule({ setup }).");
}

function createModuleOptions(module: unknown, options: unknown): unknown {
  if (isPlainObject(module) && isPlainObject(module.defaults)) {
    return {
      ...module.defaults,
      ...(isPlainObject(options) ? options : {})
    };
  }

  return options;
}

function resolveBuiltinModule(specifier: string): BuiltinResuxModule | null {
  const normalized = specifier.startsWith("resux:") ? specifier.slice("resux:".length) : specifier;
  return builtinModules[normalized] ?? null;
}

const i18nBuiltinModule: BuiltinResuxModule = {
  meta: { configKey: "i18n" },
  async setup(options, resux) {
    const imported = await import("../i18n/index.js");
    const module = imported.default ?? imported;
    const setup = getModuleSetup(module);
    await setup(options, resux);
  }
};

const seoBuiltinModule: BuiltinResuxModule = {
  meta: { configKey: "seo" },
  async setup(options, resux) {
    const imported = await import("../seo/index.js");
    const module = imported.default ?? imported;
    const setup = getModuleSetup(module);
    await setup(options, resux);
  }
};

const aeoBuiltinModule: BuiltinResuxModule = {
  meta: { configKey: "aeo" },
  async setup(options, resux) {
    const imported = await import("../aeo/index.js");
    const module = imported.default ?? imported;
    const setup = getModuleSetup(module);
    await setup(options, resux);
  }
};

const geoBuiltinModule: BuiltinResuxModule = {
  meta: { configKey: "geo" },
  async setup(options, resux) {
    const imported = await import("../geo/index.js");
    const module = imported.default ?? imported;
    const setup = getModuleSetup(module);
    await setup(options, resux);
  }
};

/**
 * The names of the built-in modules that cannot claim a top-level config key.
 *
 * A module opts into `key: { ... }` by declaring `meta.configKey`, and that object then becomes its options. security
 * and performance declare none, so a top-level `security:` or `performance:` is read by nothing - a CSP that is never
 * enforced, CSS that is never inlined - while the warning told the reader to ignore it.
 */
function keylessBuiltinModuleNames(): Set<string> {
  const names = new Set<string>();
  for (const [id, module] of Object.entries(builtinModules)) {
    const meta = (module as { meta?: { configKey?: string } }).meta;
    if (meta?.configKey) {
      continue;
    }
    names.add(id.slice(id.lastIndexOf("/") + 1));
  }
  return names;
}

/**
 * The config keys the built-in modules can claim, keyed by the module id that claims each one.
 */
function claimableBuiltinConfigKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  for (const [id, module] of Object.entries(builtinModules)) {
    const meta = (module as { meta?: { configKey?: string } }).meta;
    if (!meta?.configKey) {
      continue;
    }
    const name = id.slice(id.lastIndexOf("/") + 1);
    if (!keys.has(meta.configKey)) {
      keys.set(meta.configKey, name);
    }
  }
  return keys;
}

/**
 * A top-level key a built-in module would read, written without that module in `modules`.
 *
 * `i18n: { ... }` is a known config key, so the unknown-key warning has nothing to say about it, and the module that
 * would read it is not listed - so the object is inert: locales that never load, sitemap rules that never apply. This
 * is the mirror of the gate below, which refuses a key naming a module that cannot claim it; here the module can claim
 * the key and simply is not there, which is a warning rather than an error because the rest of the build is fine and a
 * project may be mid-migration. It names the modules entry to add.
 *
 * Printed on every build, not once per process: a warning that appears only on the first build of a watch session is
 * the one the reader never sees.
 */
function warnOnUnlistedModuleKeys(
  config: Record<string, unknown>,
  claimedConfigKeys: readonly string[],
): void {
  if (typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  const claimed = new Set(claimedConfigKeys.map((key) => key.trim()).filter(Boolean));
  // The names the project actually lists, so the message can only ever say "not listed" about a module whose name is
  // genuinely absent. A listed entry that does not claim the key - a local module written at that position, say - is
  // silent here rather than warned about: silence is a missing warning, while the wrong message sends the reader to
  // look at a line they can see is already there.
  const listed = new Set<string>();
  for (const entry of Array.isArray(config.modules) ? config.modules : []) {
    const specifier = Array.isArray(entry) ? entry[0] : entry;
    if (typeof specifier !== "string") {
      continue;
    }
    const normalized = specifier.startsWith("resux:") ? specifier.slice("resux:".length) : specifier;
    // The name as a reader would say it: a built-in specifier gives "i18n", and a local file gives "i18n" too once its
    // extension is off, because the config hands these over as resolved absolute paths.
    listed.add(normalized.slice(normalized.lastIndexOf("/") + 1).replace(/\.[cm]?[jt]sx?$/, ""));
  }
  for (const [key, moduleName] of claimableBuiltinConfigKeys()) {
    if (claimed.has(key) || listed.has(moduleName) || !isPlainObject(config[key])) {
      continue;
    }
    console.warn(
      `[resux] Warning: the top-level "${key}" is read by the "${moduleName}" module, and that module is not listed in `
      + `"modules", so nothing written there is applied. Add modules: ["resux:${moduleName}"], or move the options into `
      + `the entry: modules: [["resux:${moduleName}", { ... }]].`,
    );
  }
}

function assertNoMisplacedModuleKeys(
  config: Record<string, unknown>,
  claimedConfigKeys: readonly string[],
): void {
  const claimed = new Set(claimedConfigKeys);
  const keyless = keylessBuiltinModuleNames();
  for (const key of Object.keys(config)) {
    const name = key.trim();
    if (!name || claimed.has(name) || !keyless.has(name)) {
      continue;
    }
    // The example is the generic one on purpose: a per-module example has to be right for every module the gate can
    // fire on, and a reader who wrote `performance:` would have been shown a security option.
    throw new ResuxCompileError(
      `[resux] "${name}" is a built-in module, not a config key: the top-level form is ignored, so nothing it sets is `
      + `applied. Write it as a modules entry: modules: [["resux:${name}", { ... }]].`,
    );
  }
}

const builtinModules: Record<string, BuiltinResuxModule> = {
  i18n: i18nBuiltinModule,
  geo: geoBuiltinModule,
  "resuxjs/geo": geoBuiltinModule,
  "@resuxjs/geo": geoBuiltinModule,
  aeo: aeoBuiltinModule,
  "resuxjs/aeo": aeoBuiltinModule,
  "@resuxjs/aeo": aeoBuiltinModule,
  seo: seoBuiltinModule,
  "resuxjs/seo": seoBuiltinModule,
  "@resuxjs/seo": seoBuiltinModule,
  "resuxjs/i18n": i18nBuiltinModule,
  "@resuxjs/i18n": i18nBuiltinModule,
  security: {
    defaults: {
      route: "/**",
      contentSecurityPolicy: false
    },
    setup(options, resux) {
      const input = isPlainObject(options) ? options : {};
      const routePath = firstString(input.route) ?? "/**";
      const headers: Record<string, string> = {
        "x-content-type-options": "nosniff",
        "referrer-policy": "strict-origin-when-cross-origin",
        "x-frame-options": "SAMEORIGIN",
        "cross-origin-opener-policy": "same-origin",
        "permissions-policy": "camera=(), microphone=(), geolocation=()",
        ...(isPlainObject(input.headers) ? normalizeStringRecord(input.headers) : {})
      };
      const csp = firstString(input.contentSecurityPolicy);

      if (csp) {
        headers["content-security-policy"] = csp;
      }

      resux.addRouteRule(routePath, { headers });
      resux.extendRuntimeConfig({
        public: { securityHeaders: true },
        resuxSecurity: {
          contentSecurityPolicy: csp ?? "",
          route: routePath,
        },
      });
    }
  },
  performance: {
    defaults: {
      // assetMaxAge is deliberately absent: the setup below defaults it, and keeping it out of the merged defaults is
      // what lets the module tell an app that chose a value from one that did not (the media handlers need to know).
      routePayloadNoStore: true,
      inlineCss: true,
      inlineCssMaxBytes: 65_536
    },
    setup(options, resux) {
      const input = isPlainObject(options) ? options : {};
      const maxAge = Number.isFinite(input.assetMaxAge) ? Math.max(0, Math.floor(input.assetMaxAge as number)) : 31536000;
      const inlineCss = input.inlineCss !== false;
      const inlineCssMaxBytes = Number.isFinite(input.inlineCssMaxBytes)
        ? Math.max(0, Math.floor(input.inlineCssMaxBytes as number))
        : 65_536;
      const noStore = input.routePayloadNoStore !== false;

      // The asset and payload headers are decided in one place: the Nitro config the CLI generates, which writes the
      // values published below. Registering route rules for those paths here as well made a second source of the same
      // header value, and it always lost to the generated config, so runtime-client.mjs, runtime/**, image, video and
      // the /__resux/route payload rule are deliberately NOT registered here.
      //
      // Component and island modules stay registered: their entries in the build manifest are read as the record of
      // what the server does for fixed file names, which must never be cached as immutable across deploys. Do not
      // delete them to "finish the cleanup".
      resux.addRouteRule("/__resux/handlers/**", { cache: false });
      resux.addRouteRule("/__resux/vue-islands/**", { cache: false });

      resux.extendRuntimeConfig({
        public: {
          performanceModule: {
            assetMaxAge: maxAge,
            routePayloadNoStore: noStore,
            // Internal: tells the media handlers whether the value above was chosen by the app or is the default.
            assetMaxAgeConfigured: input.assetMaxAge !== undefined,
            inlineCss,
            inlineCssMaxBytes,
          },
        },
      });
    }
  }
};

function firstString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function resolveModuleSpecifier(specifier: string, root: string): string {
  if (specifier.startsWith(".") || specifier.startsWith("/") || specifier.startsWith("file:")) {
    const resolved = specifier.startsWith("file:")
      ? new URL(specifier)
      : path.resolve(root, specifier);
    const file = resolved instanceof URL ? fileURLToPath(resolved) : resolved;
    return resolveLocalModuleFile(file);
  }

  return require.resolve(specifier, { paths: [root] });
}

function resolveLocalModuleFile(file: string): string {
  const candidates = [
    file,
    `${file}.ts`,
    `${file}.mts`,
    `${file}.js`,
    `${file}.mjs`,
    path.join(file, "index.ts"),
    path.join(file, "index.mts"),
    path.join(file, "index.js"),
    path.join(file, "index.mjs")
  ];
  const found = candidates.find((candidate) => ts.sys.fileExists(candidate));

  if (!found) {
    throw new Error(`Cannot resolve Resux module "${file}".`);
  }

  return found;
}

async function moduleImportUrl(file: string, outDir: string): Promise<string> {
  if (/\.[cm]?ts$/.test(file)) {
    const outputFile = path.join(outDir, "server", "config-modules", `${safeModuleFileName(file)}.mjs`);
    await writeFile(outputFile, transpileConfigSupportModule(file), "utf8");
    return pathToFileURL(outputFile).href;
  }

  return pathToFileURL(file).href;
}

function transpileConfigSupportModule(file: string): string {
  const source = normalizeConfigHelpers(ts.sys.readFile(file) ?? "");
  return ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ES2022,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove
    }
  }).outputText;
}

function isMissingPathError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function safeModuleFileName(file: string): string {
  return normalizePath(path.resolve(file)).replace(/[^A-Za-z0-9_-]+/g, "_");
}

function nextBindingId(state: CompileTemplateState): string {
  return `b${state.bindingIndex++}`;
}

function nextInlineHandlerName(state: CompileTemplateState): string {
  return `__rx_inline_${state.inlineHandlerIndex++}`;
}

function routeScore(routePath: string): number {
  return routePath
    .split("/")
    .filter(Boolean)
    .reduce((score, part) => score + (part.startsWith(":") ? 1 : 3), 0);
}

async function discoverVueFiles(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...await discoverVueFiles(fullPath));
      } else if (entry.isFile() && entry.name.endsWith(".vue")) {
        files.push(fullPath);
      }
    }

    return files.sort(compareStrings);
  } catch (error) {
    // A folder that is not there is a project without it, which is fine: a project with no layouts has no layouts.
    // A folder that is there and cannot be read would compile to no pages, and the app would build and serve 404 for
    // every route with nothing said, so it fails the build naming the folder.
    if (isMissingPathError(error)) {
      return [];
    }
    throw new Error(
      `[resux] Cannot read ${dir}: the page scan could not list it (${describeError(error)}). `
      + "A folder that cannot be read would build an app with no routes, so the build stops here.",
    );
  }
}

async function discoverAppVueFiles(root: string, dirName: string): Promise<string[]> {
  return unique([
    ...await discoverVueFiles(path.join(root, dirName)),
    ...await discoverVueFiles(path.join(root, "app", dirName))
  ]);
}

async function discoverVueFilesFromDirs(dirs: string[]): Promise<string[]> {
  const files: string[] = [];
  for (const dir of dirs) {
    files.push(...await discoverVueFiles(dir));
  }
  return unique(files);
}

async function discoverSupportTsFiles(root: string, dirName: string): Promise<string[]> {
  const dirs = [path.join(root, dirName), path.join(root, "app", dirName)];
  const files: string[] = [];

  for (const dir of dirs) {
    files.push(...await discoverSupportTsFilesInDir(dir));
  }

  return unique(files).sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
}

function isClientEnhancementSupportFile(file: string): boolean {
  return /\.client\.[cm]?[tj]s$/.test(file) && !/\.d\.[cm]?[tj]s$/.test(file);
}

async function discoverSkippedClientEnhancementFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const relativeDir of CLIENT_ENHANCEMENT_DIR_CANDIDATES) {
    files.push(...await discoverSupportTsFilesInDir(path.join(root, relativeDir)));
  }
  const all = unique(files).map((file) => path.resolve(file));
  const registered = all.filter((file) => isClientEnhancementSupportFile(file));
  const candidates = all.filter((file) => !isClientEnhancementSupportFile(file));
  if (candidates.length === 0) {
    return [];
  }
  // A helper module that a registered enhancement imports is not a mistake, so it stays quiet. Walk the local import
  // graph from the registered files and treat everything it reaches as intentional.
  const byResolvedPath = new Map<string, string>();
  for (const file of all) {
    byResolvedPath.set(normalizePath(stripScriptExtension(file)), file);
  }
  const reached = new Set<string>();
  const queue = [...registered];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    let source = "";
    try {
      source = await readFile(current, "utf8");
    } catch {
      continue;
    }
    for (const record of collectPackageImportsFromSource(source)) {
      if (!isFileImportSpecifier(record.specifier)) {
        continue;
      }
      const resolved = normalizePath(stripScriptExtension(path.resolve(path.dirname(current), record.specifier)));
      const target = byResolvedPath.get(resolved);
      if (target && !reached.has(target)) {
        reached.add(target);
        queue.push(target);
      }
    }
  }
  return candidates
    .filter((file) => !reached.has(file))
    .sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
}

function stripScriptExtension(file: string): string {
  return file.replace(/\.[cm]?[tj]s$/, "");
}

// A specifier that points at a file in the project rather than at a package: relative, absolute, or a Windows drive path.
function isFileImportSpecifier(specifier: string): boolean {
  return specifier.startsWith(".") || specifier.startsWith("/") || /^[A-Za-z]:[\\/]/.test(specifier);
}

async function discoverClientEnhancementFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const relativeDir of CLIENT_ENHANCEMENT_DIR_CANDIDATES) {
    const absoluteDir = path.join(root, relativeDir);
    files.push(...await discoverSupportTsFilesInDir(absoluteDir));
  }
  return unique(files)
    .map((file) => path.resolve(file))
    .filter((file) => isClientEnhancementSupportFile(file))
    .sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
}

async function discoverAutoImportsFromDirs(
  root: string,
  dirs: string[]
): Promise<Array<{ from: string; name: string; as?: string }>> {
  const entries: Array<{ from: string; name: string; as?: string }> = [];
  for (const dir of dirs) {
    const files = await discoverSupportTsFilesInDir(dir);
    for (const file of files) {
      const source = await readFile(file, "utf8");
      const names = collectNamedExportsFromSource(file, source);
      const relative = normalizePath(path.relative(root, file).replace(/\.[cm]?[tj]s$/, ""));
      const from = relative.startsWith(".") ? relative : `./${relative}`;
      for (const name of names) {
        entries.push({ from, name });
      }
    }
  }
  return dedupeImports(entries);
}

function collectNamedExportsFromSource(file: string, source: string): string[] {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true, ts.ScriptKind.TS);
  const names = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (!isStatementExported(statement)) {
      continue;
    }
    if (ts.isFunctionDeclaration(statement) && statement.name) {
      names.add(statement.name.text);
      continue;
    }
    if (ts.isClassDeclaration(statement) && statement.name) {
      names.add(statement.name.text);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          names.add(declaration.name.text);
        }
      }
      continue;
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
      for (const specifier of statement.exportClause.elements) {
        names.add(specifier.name.text);
      }
    }
  }
  return [...names].sort(compareStrings);
}

function isStatementExported(statement: ts.Statement): boolean {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;
  return Boolean(modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword));
}

// First match wins, so handlers are ordered the way Nitro ranks routes: at the first segment where two paths differ, a static segment goes before a `:param`, and a `:param` before a `:catch*` catch-all. A shorter path (no segment left) goes before a longer one.
function compareServerRoutePaths(left: string, right: string): number {
  const rank = (segment: string | undefined): number => segment === undefined ? -1 : segment.startsWith(":") ? (segment.endsWith("*") ? 2 : 1) : 0;
  const leftSegments = left.split("/").filter(Boolean);
  const rightSegments = right.split("/").filter(Boolean);
  for (let index = 0; index < Math.max(leftSegments.length, rightSegments.length); index += 1) {
    const difference = rank(leftSegments[index]) - rank(rightSegments[index]);
    if (difference !== 0) return difference;
  }
  return left.localeCompare(right);
}

// For one path, method-specific handlers sort before the any-method handler, so `hi.get.ts` wins over `hi.ts` for GET like in Nitro.
function uniqueServerHandlers(records: Array<{ file: string; path: string; method?: string }>): Array<{ file: string; path: string; method?: string }> {
  const map = new Map<string, { file: string; path: string; method?: string }>();
  for (const record of records) {
    const key = `${record.method ?? ""}::${normalizeRoutePath(record.path)}::${normalizePath(path.resolve(record.file))}`;
    map.set(key, { file: path.resolve(record.file), path: normalizeRoutePath(record.path), ...(record.method ? { method: record.method } : {}) });
  }
  return [...map.values()].sort((left, right) => compareServerRoutePaths(left.path, right.path) || Number(!left.method) - Number(!right.method) || (left.method ?? "").localeCompare(right.method ?? "") || normalizePath(left.file).localeCompare(normalizePath(right.file)));
}

async function writeModuleTemplates(outDir: string, contributions: ResuxModuleContributions): Promise<string[]> {
  const written: string[] = [];
  for (const template of [...contributions.templates, ...contributions.typeTemplates]) {
    if (template.write === false) {
      continue;
    }
    const target = path.join(outDir, "templates", template.filename);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, await template.getContents(), "utf8");
    written.push(target);
  }
  return written.sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
}

interface RuntimeArtifactsInput {
  routes: RouteManifestRecord[];
  components: CompiledComponent[];
  layouts: CompiledComponent[];
  plugins: CompiledPlugin[];
  clientEnhancements: ClientEnhancementManifestEntry[];
  middleware: CompiledMiddleware[];
  serverMiddleware: CompiledServerMiddleware[];
  serverHandlers: ServerHandlerRecord[];
  vueIslands: VueIslandRecord[];
  app?: CompiledComponent;
  error?: CompiledComponent;
  runtimeConfig: Record<string, unknown>;
  routeRules: Record<string, RouteRuleConfig>;
  packages: PackageManifestEntry[];
  buildOptions: { vite: "build" | "dev"; server: "bundle" | "modules" };
  imageTransforms: RecordedImageTransform[];
  imageTransformsUnread: { dynamicTags: number; computedOptions: number };
  contributions: ResuxModuleContributions;
}

interface RuntimeArtifacts {
  manifest: Record<string, unknown>;
  buildManifest: Record<string, unknown>;
  routesSource: string;
  pluginsSource: string;
  middlewareSource: string;
  componentsSource: string;
  importsSource: string;
  appSource: string;
  resuxDts: string;
  importsDts: string;
  componentsDts: string;
  serverRoutesDts: string;
  diagnostics: {
    routeManifest: Record<string, unknown>[];
    pluginManifest: Record<string, unknown>[];
    clientEnhancementManifest: Record<string, unknown>[];
    middlewareManifest: Record<string, unknown>[];
    componentManifest: Record<string, unknown>[];
  };
}

/**
 * The app's own origin, as `siteUrl` states it, or undefined when the app does not say. Configuration only: nothing here
 * reads an environment variable or a request header, so the value is the same in every process and cannot be influenced
 * by a caller. A value that can never work - not a URL, not http(s), carrying a query or a fragment - fails the build
 * rather than being quietly ignored, because ignoring it would change behaviour without saying so. A path is lossy, not
 * broken: it is dropped with a warning, since an origin is all the server needs.
 */
function normalizeSiteOrigin(value: unknown): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`"siteUrl" must be a string, but it is a ${typeof value}. Set it to the app's public origin, e.g. "https://example.com".`);
  }
  const raw = value.trim();
  if (raw === "") {
    // Set and empty is not the same as absent: it is a value that can never work, so it fails rather than quietly
    // meaning "unset".
    throw new Error('"siteUrl" is set but empty. Remove the key to leave the origin unset, or set it to the app\'s public origin, e.g. "https://example.com".');
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`"siteUrl" is not an absolute URL: ${JSON.stringify(raw)}. Set it to the app's public origin, e.g. "https://example.com".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`"siteUrl" must use http or https, but it uses ${parsed.protocol}. Set it to the app's public origin, e.g. "https://example.com".`);
  }
  if (parsed.username || parsed.password) {
    // An origin never carries credentials, so keeping them would mean silently fetching as someone. Dropping them would
    // be a silent substitution; neither is allowed.
    throw new Error(`"siteUrl" cannot include credentials: ${JSON.stringify(raw)}. Set it to the app's public origin, e.g. "https://example.com".`);
  }
  if (parsed.search || parsed.hash) {
    throw new Error(`"siteUrl" must be an origin, but it carries ${parsed.search ? "a query" : "a fragment"}: ${JSON.stringify(raw)}. Set it to the app's public origin, e.g. "https://example.com".`);
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    console.warn(
      `[resux] Warning: "siteUrl" includes the path ${JSON.stringify(parsed.pathname)}, which the server does not use. The app's origin ${JSON.stringify(parsed.origin)} is what it applies; set "siteUrl" to the origin alone to keep the two in step.`,
    );
  }
  return parsed.origin;
}

function buildRuntimeArtifacts(input: RuntimeArtifactsInput): RuntimeArtifacts {
  const manifest = {
    routes: input.routes,
    components: input.components.map(({ id, name, file, handlers, styles, styleScopeId, meta }) => ({ id, name, file, handlers, styles, styleScopeId, meta })),
    layouts: input.layouts.map(({ id, name, file, styles, styleScopeId }) => ({ id, name, file, styles, styleScopeId })),
    plugins: input.plugins.map(({ id, file, mode }) => ({ id, file, mode })),
    clientEnhancements: input.clientEnhancements.map(({ name, id, file, src }) => ({ name, id, file, src })),
    middleware: input.middleware.map(({ id, name, file, global, mode }) => ({ id, name, file, global, mode })),
    serverMiddleware: input.serverMiddleware.map(({ id, file }) => ({ id, file })),
    serverHandlers: input.serverHandlers.map(({ id, path: routePath, method, file, params }) => ({ id, path: routePath, ...(method ? { method } : {}), file, params })),
    vueIslands: input.vueIslands,
    app: input.app?.id,
    error: input.error?.id,
    runtimeConfig: input.runtimeConfig,
    routeRules: input.routeRules,
    packages: input.packages,
    features: input.buildOptions
  };

  const buildManifest = {
    routes: input.routes.map((route) => route.path),
    serverHandlers: input.serverHandlers.map((handler) => ({ path: handler.path, ...(handler.method ? { method: handler.method } : {}), file: handler.file })),
    plugins: input.plugins.map((plugin) => ({ file: plugin.file, mode: plugin.mode })),
    clientEnhancements: input.clientEnhancements.map((entry) => ({ name: entry.name, id: entry.id, file: entry.file, src: entry.src })),
    middleware: input.middleware.map((entry) => ({ name: entry.name, file: entry.file, mode: entry.mode, global: entry.global })),
    components: input.components.map((component) => ({ name: component.name, file: component.file })),
    assets: [],
    imageTransforms: input.imageTransforms,
    imageTransformsUnread: input.imageTransformsUnread,
    routeRules: Object.entries(input.routeRules).map(([routePath, rule]) => ({ path: routePath, rule })),
    runtimeConfig: input.runtimeConfig,
    packages: input.packages
  };

  const componentMap = new Map<string, typeof input.components[0]>();
  for (const component of input.components) {
    componentMap.set(component.name, component);
    const basename = pascalCase(path.basename(component.file, ".vue"));
    if (!componentMap.has(basename)) {
      componentMap.set(basename, component);
    }
  }
  const componentNames = unique([...componentMap.keys()].filter(Boolean)).sort(compareStrings);
  const imports = dedupeImports([...BUILTIN_AUTO_IMPORTS, ...input.contributions.imports]);
  const importsSignatures = imports
    .map((entry) => `${entry.name}${entry.as ? ` as ${entry.as}` : ""} from ${entry.from}`)
    .join("\n");

  const routesSource = `export default ${JSON.stringify(input.routes.map((route) => ({ id: route.id, path: route.path, file: route.file, params: route.params, componentId: route.componentId, meta: route.meta })), null, 2)};\n`;
  const pluginsSource = `export default ${JSON.stringify(input.plugins.map((plugin) => ({ id: plugin.id, file: plugin.file, mode: plugin.mode })), null, 2)};\n`;
  const middlewareSource = `export default ${JSON.stringify(input.middleware.map((entry) => ({ id: entry.id, name: entry.name, file: entry.file, global: entry.global, mode: entry.mode })), null, 2)};\n`;
  const componentsSource = `export default ${JSON.stringify([...componentMap.entries()].map(([name, comp]) => ({ id: comp.id, name, file: comp.file })), null, 2)};\n`;
  const importsSource = `export default ${JSON.stringify(imports, null, 2)};\n`;
  const appSource = [
    `import routes from "./routes.mjs";`,
    `import plugins from "./plugins.mjs";`,
    `import middleware from "./middleware.mjs";`,
    `import components from "./components.mjs";`,
    `import imports from "./imports.mjs";`,
    `export default {`,
    `  app: ${JSON.stringify(input.app?.id ?? null)},`,
    `  error: ${JSON.stringify(input.error?.id ?? null)},`,
    `  routes,`,
    `  plugins,`,
    `  middleware,`,
    `  components,`,
    `  imports`,
    `};`,
    ``
  ].join("\n");
  const resuxDts = [
    `export interface ResuxGeneratedAppManifest {`,
    `  app: string | null;`,
    `  error: string | null;`,
    `  routes: Array<{ id: string; path: string; file: string; params: string[]; componentId: string }>;`,
    `  plugins: Array<{ id: string; file: string; mode: "all" | "server" | "client" }>;`,
    `  clientEnhancements: Array<{ name: string; id: string; file: string; src: string }>;`,
    `  middleware: Array<{ id: string; name: string; file: string; mode: "all" | "server" | "client"; global: boolean }>;`,
    `  components: Array<{ id: string; name: string; file: string }>;`,
    `  imports: Array<{ from: string; name: string; as?: string }>;`,
    `}`,
    `declare const manifest: ResuxGeneratedAppManifest;`,
    `export default manifest;`,
    ``
  ].join("\n");
  const seenGlobalNames = new Set<string>();
  const userImportGlobals: string[] = [];
  for (const entry of imports) {
    if (entry.from === "resuxjs") {
      continue;
    }
    const globalName = entry.as ?? entry.name;
    if (seenGlobalNames.has(globalName)) {
      continue;
    }
    seenGlobalNames.add(globalName);
    const isProjectFile = entry.from.startsWith("./") || entry.from.startsWith("../");
    let specifier = entry.from;
    if (isProjectFile) {
      const relative = entry.from.startsWith("./") ? entry.from.slice(2) : entry.from;
      const withExtension = /\.[cm]?[jt]s$/.test(relative) ? relative : `${relative}.js`;
      specifier = `%%TYPES_ROOT%%/${withExtension}`;
    }
    userImportGlobals.push(`  const ${globalName}: typeof import("${specifier}")["${entry.name}"];`);
  }
  const importsDts = [
    `// Generated by Resux`,
    `declare module "resuxjs" {`,
    `  export interface ResuxAutoImportsRegistry {`,
    ...(importsSignatures ? imports.map((entry) => `    "${entry.as ?? entry.name}": typeof import("${entry.from}")["${entry.name}"];`) : ["    // no user imports detected"]),
    `  }`,
    `}`,
    `declare global {`,
    ...(userImportGlobals.length ? userImportGlobals : ["  // no user imports detected"]),
    `}`,
    `export {};`,
    ``
  ].join("\n");
  const componentsDts = [
    `declare module "resuxjs/components" {`,
    `  export interface ResuxComponentsRegistry {`,
    ...(componentNames.length ? componentNames.map((name) => `    "${name}": unknown;`) : ["    // no components detected"]),
    `  }`,
    `}`,
    `export {};`,
    ``
  ].join("\n");
  const serverRoutesDts = [
    `declare module "resuxjs/server-routes" {`,
    `  export interface ResuxServerRouteMap {`,
    ...(input.serverHandlers.length
      ? [...new Set(input.serverHandlers.map((handler) => handler.path))].map((routePath) => `    "${routePath}": unknown;`)
      : ["    // no server routes detected"]),
    `  }`,
    `}`,
    `export {};`,
    ``
  ].join("\n");

  return {
    manifest: manifest as Record<string, unknown>,
    buildManifest: buildManifest as Record<string, unknown>,
    routesSource,
    pluginsSource,
    middlewareSource,
    componentsSource,
    importsSource,
    appSource,
    resuxDts,
    importsDts,
    componentsDts,
    serverRoutesDts,
    diagnostics: {
      routeManifest: input.routes.map((route) => ({ id: route.id, path: route.path, file: route.file, params: route.params })),
      pluginManifest: input.plugins.map((plugin) => ({ id: plugin.id, file: plugin.file, mode: plugin.mode })),
      clientEnhancementManifest: input.clientEnhancements.map((entry) => ({ name: entry.name, id: entry.id, file: entry.file, src: entry.src })),
      middlewareManifest: input.middleware.map((entry) => ({ id: entry.id, name: entry.name, file: entry.file, global: entry.global, mode: entry.mode })),
      componentManifest: input.components.map((component) => ({ id: component.id, name: component.name, file: component.file }))
    }
  };
}

function importsDtsForLocation(importsDts: string, locationDir: string, appRoot: string): string {
  const typesRoot = path.relative(locationDir, appRoot).split(path.sep).join("/") || ".";
  return importsDts.replaceAll("%%TYPES_ROOT%%", typesRoot);
}

async function writeGeneratedArtifacts(outDir: string, artifacts: RuntimeArtifacts, dev: boolean, appRoot: string = path.dirname(outDir)): Promise<void> {
  await writeFile(path.join(outDir, "manifest.json"), JSON.stringify(artifacts.manifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "manifest", "build-manifest.json"), JSON.stringify(artifacts.buildManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "routes.mjs"), artifacts.routesSource, "utf8");
  await writeFile(path.join(outDir, "plugins.mjs"), artifacts.pluginsSource, "utf8");
  await writeFile(path.join(outDir, "middleware.mjs"), artifacts.middlewareSource, "utf8");
  await writeFile(path.join(outDir, "components.mjs"), artifacts.componentsSource, "utf8");
  await writeFile(path.join(outDir, "imports.mjs"), artifacts.importsSource, "utf8");
  await writeFile(path.join(outDir, "app.mjs"), artifacts.appSource, "utf8");
  await writeFile(path.join(outDir, "resux.d.ts"), artifacts.resuxDts, "utf8");
  await writeFile(path.join(outDir, "imports.d.ts"), importsDtsForLocation(artifacts.importsDts, outDir, appRoot), "utf8");
  await writeFile(path.join(outDir, "components.d.ts"), artifacts.componentsDts, "utf8");
  await writeFile(path.join(outDir, "server-routes.d.ts"), artifacts.serverRoutesDts, "utf8");
  await writeFile(path.join(outDir, "types", "resux.d.ts"), artifacts.resuxDts, "utf8");
  await writeFile(path.join(outDir, "types", "imports.d.ts"), importsDtsForLocation(artifacts.importsDts, path.join(outDir, "types"), appRoot), "utf8");
  await writeFile(path.join(outDir, "types", "components.d.ts"), artifacts.componentsDts, "utf8");
  await writeFile(path.join(outDir, "types", "server-routes.d.ts"), artifacts.serverRoutesDts, "utf8");
  if (!dev) {
    return;
  }
  await mkdir(path.join(outDir, "dev"), { recursive: true });
  await writeFile(path.join(outDir, "dev", "route-manifest.json"), JSON.stringify(artifacts.diagnostics.routeManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "dev", "plugin-manifest.json"), JSON.stringify(artifacts.diagnostics.pluginManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "dev", "client-enhancement-manifest.json"), JSON.stringify(artifacts.diagnostics.clientEnhancementManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "dev", "middleware-manifest.json"), JSON.stringify(artifacts.diagnostics.middlewareManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "dev", "component-manifest.json"), JSON.stringify(artifacts.diagnostics.componentManifest, null, 2), "utf8");
  await writeFile(path.join(outDir, "dev", "imports.d.ts"), importsDtsForLocation(artifacts.importsDts, path.join(outDir, "dev"), appRoot), "utf8");
  await writeFile(path.join(outDir, "dev", "resux.d.ts"), artifacts.resuxDts, "utf8");
}

function uniquePackageSourceFiles(entries: PackageSourceFileInput[]): PackageSourceFileInput[] {
  const map = new Map<string, PackageSourceFileInput>();
  for (const entry of entries) {
    const resolved = path.resolve(entry.file);
    const key = normalizePath(resolved);
    const existing = map.get(key);
    if (!existing) {
      map.set(key, { file: resolved, mode: entry.mode });
      continue;
    }
    if (existing.mode === entry.mode) {
      continue;
    }
    map.set(key, { file: resolved, mode: "all" });
  }
  return [...map.values()].sort((left, right) => normalizePath(left.file).localeCompare(normalizePath(right.file)));
}

function isPackageSpecifier(specifier: string): boolean {
  if (!specifier) {
    return false;
  }
  if (
    specifier.startsWith(".")
    || specifier.startsWith("/")
    || specifier.startsWith("http://")
    || specifier.startsWith("https://")
    || specifier.startsWith("data:")
    || specifier.startsWith("file:")
    || specifier.startsWith("virtual:")
    || specifier.startsWith("node:")
  ) {
    return false;
  }
  return true;
}

function normalizePackageName(specifier: string): string {
  const clean = specifier.split("?")[0]?.split("#")[0] ?? specifier;
  const segments = clean.split("/");
  if (clean.startsWith("@")) {
    return segments.length >= 2 ? `${segments[0]}/${segments[1]}` : clean;
  }
  return segments[0] ?? clean;
}

function collectPackageImportsFromSource(source: string): Array<{ specifier: string; dynamic: boolean; css: boolean }> {
  const imports: Array<{ specifier: string; dynamic: boolean; css: boolean }> = [];
  const staticRegex = /import\s+(?:type\s+)?(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRegex = /import\(\s*["']([^"']+)["']\s*\)/g;
  const requireRegex = /require\(\s*["']([^"']+)["']\s*\)/g;
  const packageApiRegex = /(?:useClientPackage|useLazyPackage|defineClientOnlyPackage|defineLazyPackage)(?:\s*<[\s\S]*?>)?\(\s*([A-Za-z_$][A-Za-z0-9_$]*|["'][^"']+["'])\s*(?:,\s*\{([\s\S]*?)\})?\s*\)/g;
  const packageConstRegex = /(?:^|[;\r\n])\s*const\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*["']([^"']+)["']/g;
  const cssArrayRegex = /css\s*:\s*\[([\s\S]*?)\]/g;
  const cssStringRegex = /css\s*:\s*["']([^"']+)["']/g;
  const stringLiteralRegex = /["']([^"']+)["']/g;
  const packageConstMap = new Map<string, string>();

  for (const match of source.matchAll(packageConstRegex)) {
    const name = (match[1] ?? "").trim();
    const value = (match[2] ?? "").trim();
    if (!name || !value) {
      continue;
    }
    packageConstMap.set(name, value);
  }

  for (const match of source.matchAll(staticRegex)) {
    const specifier = match[1] ?? "";
    imports.push({
      specifier,
      dynamic: false,
      css: /\.css(?:[?#]|$)/i.test(specifier),
    });
  }
  for (const match of source.matchAll(dynamicRegex)) {
    const specifier = match[1] ?? "";
    imports.push({
      specifier,
      dynamic: true,
      css: /\.css(?:[?#]|$)/i.test(specifier),
    });
  }
  for (const match of source.matchAll(requireRegex)) {
    const specifier = match[1] ?? "";
    imports.push({
      specifier,
      dynamic: false,
      css: /\.css(?:[?#]|$)/i.test(specifier),
    });
  }
  for (const match of source.matchAll(packageApiRegex)) {
    const token = (match[1] ?? "").trim();
    const specifier = token.startsWith("\"") || token.startsWith("'")
      ? token.slice(1, -1).trim()
      : (packageConstMap.get(token) ?? "");
    const optionsSource = match[2] ?? "";
    if (specifier.length > 0) {
      imports.push({
        specifier,
        dynamic: true,
        css: false,
      });
    }
    for (const cssArray of optionsSource.matchAll(cssArrayRegex)) {
      const content = cssArray[1] ?? "";
      for (const cssEntry of content.matchAll(stringLiteralRegex)) {
        const cssSpecifier = (cssEntry[1] ?? "").trim();
        if (!cssSpecifier) {
          continue;
        }
        imports.push({
          specifier: cssSpecifier,
          dynamic: true,
          css: true,
        });
      }
    }
    for (const cssValue of optionsSource.matchAll(cssStringRegex)) {
      const cssSpecifier = (cssValue[1] ?? "").trim();
      if (!cssSpecifier) {
        continue;
      }
      imports.push({
        specifier: cssSpecifier,
        dynamic: true,
        css: true,
      });
    }
  }

  return imports;
}

const CLIENT_ONLY_SERVER_STUB =
  "const __rxClientOnlyStub = () => new Proxy(function () {}, { get: () => undefined, apply: () => undefined, construct: () => ({}) });";

/**
 * Replaces static imports of packages.clientOnly packages (and their subpaths) in a server module with stub bindings,
 * so the package is not evaluated on the server and Nitro does not bundle it. Property reads give undefined, which the
 * template renders as empty until the browser takes over.
 * @internal
 */
export function stubClientOnlyPackageImports(source: string, clientOnly: string[]): string {
  if (clientOnly.length === 0) {
    return source;
  }
  const matches = (specifier: string): boolean =>
    clientOnly.some((name) => specifier === name || specifier.startsWith(`${name}/`));
  let used = false;
  const mark = (): void => {
    used = true;
  };

  /**
   * The bindings an import clause asks for, as `const` lines over the stub. Every form the clause can take is handled
   * by name: a default binding, a namespace binding, or both (`import thing, * as ns from`), which used to reach the
   * generic branch and emit `const thing * as ns = ...`, a syntax error in the user's build.
   */
  const importBindings = (clause: string): string[] => {
    const lines: string[] = [];
    let rest = clause.trim();
    const named = /\{([^}]*)\}/.exec(rest);
    if (named) {
      const names = named[1]!
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part && !part.startsWith("type "))
        .map((part) => part.replace(/\s+as\s+/, ": "));
      if (names.length) lines.push(`const { ${names.join(", ")} } = __rxClientOnlyStub();`);
      rest = rest.replace(named[0], "");
    }
    for (const part of rest.split(",").map((entry) => entry.trim()).filter(Boolean)) {
      const namespace = /^\*\s+as\s+([\w$]+)$/.exec(part);
      if (namespace) {
        lines.push(`const ${namespace[1]} = __rxClientOnlyStub();`);
      } else if (/^[\w$]+$/.test(part)) {
        lines.push(`const ${part} = __rxClientOnlyStub();`);
      }
    }
    return lines;
  };

  /**
   * A re-export keeps the module's export surface without evaluating the package: the names are bound to the stub and
   * exported from the local binding. `export * from` names nothing, so the statement is dropped; the build warning that
   * names the file and `useClientPackage` is what tells the author to move it.
   */
  const reExport = (clause: string): string => {
    const local: string[] = [];
    const exported: string[] = [];
    for (const part of clause.split(",").map((entry) => entry.trim()).filter((entry) => entry && !entry.startsWith("type "))) {
      const parsed = /^([\w$]+)(?:\s+as\s+([\w$]+))?$/.exec(part);
      if (!parsed) continue;
      if (parsed[1] === "default" && !parsed[2]) {
        local.push("default: __rxClientOnlyDefault");
        exported.push("__rxClientOnlyDefault as default");
        continue;
      }
      local.push(parsed[2] ? `${parsed[1]}: ${parsed[2]}` : parsed[1]!);
      exported.push(parsed[2] ?? parsed[1]!);
    }
    if (!local.length) return "";
    return `const { ${local.join(", ")} } = __rxClientOnlyStub();\nexport { ${exported.join(", ")} };`;
  };

  // A side-effect import runs the package for its side effects; on the server there is nothing to run.
  let out = source.replace(/^[ \t]*import\s*["']([^"']+)["'];?[ \t]*$/gm, (whole, specifier: string) => {
    if (!matches(specifier)) return whole;
    mark();
    return "";
  });

  // A static import with bindings.
  out = out.replace(
    /^[ \t]*import\s+(?!type\b)([^'";]*?)\s+from\s+["']([^"']+)["'];?[ \t]*$/gm,
    (whole, clause: string, specifier: string) => {
      if (!matches(specifier)) return whole;
      mark();
      return importBindings(clause).join("\n");
    },
  );

  // A named re-export.
  out = out.replace(
    /^[ \t]*export\s*\{([^}]*)\}\s*from\s*["']([^"']+)["'];?[ \t]*$/gm,
    (whole, clause: string, specifier: string) => {
      if (!matches(specifier)) return whole;
      mark();
      return reExport(clause);
    },
  );

  // A namespace re-export.
  out = out.replace(
    /^[ \t]*export\s*\*\s*as\s+([\w$]+)\s*from\s*["']([^"']+)["'];?[ \t]*$/gm,
    (whole, name: string, specifier: string) => {
      if (!matches(specifier)) return whole;
      mark();
      return `const ${name} = __rxClientOnlyStub();\nexport { ${name} };`;
    },
  );

  // A star re-export names nothing to bind.
  out = out.replace(/^[ \t]*export\s*\*\s*from\s*["']([^"']+)["'];?[ \t]*$/gm, (whole, specifier: string) => {
    if (!matches(specifier)) return whole;
    mark();
    return "";
  });

  // A dynamic import of a clientOnly package resolves to the stub instead of loading the package on the server.
  out = out.replace(/\bimport\s*\(\s*(["'])([^"']+)\1\s*\)/g, (whole, _quote: string, specifier: string) => {
    if (!matches(specifier)) return whole;
    mark();
    return "Promise.resolve(__rxClientOnlyStub())";
  });

  return used ? `${CLIENT_ONLY_SERVER_STUB}\n${out}` : out;
}

function readConfiguredPackages(runtimeConfig: Record<string, unknown>): ResuxPackagesConfig {
  const directPackages = (runtimeConfig as ResuxConfig).packages;
  if (isPlainObject(directPackages)) {
    return directPackages as ResuxPackagesConfig;
  }
  const nestedRuntimeConfig = isPlainObject((runtimeConfig as ResuxConfig).runtimeConfig)
    ? (runtimeConfig as ResuxConfig).runtimeConfig as Record<string, unknown>
    : null;
  const nestedPublic = nestedRuntimeConfig && isPlainObject(nestedRuntimeConfig.public)
    ? nestedRuntimeConfig.public as Record<string, unknown>
    : null;
  const nestedPackages = nestedPublic?.packages;
  if (isPlainObject(nestedPackages)) {
    return nestedPackages as ResuxPackagesConfig;
  }
  return {};
}

/**
 * The app's own answer to "are this app's islands rendered on the server", read from `islands.server` in its config.
 *
 * A value that is neither of the two the type allows stops the build rather than falling back to the default: an app
 * that wrote `server: "clientonly"` asked for browser-only islands and would otherwise get server-rendered ones with
 * nothing said, which is the substitution this setting exists to make impossible. The accepted set is named in the
 * message, the way an out-of-range image parameter names its own.
 */
function readIslandsServerMode(runtimeConfig: Record<string, unknown>): "required" | "client-only" {
  const islands = (runtimeConfig as ResuxConfig).islands;
  if (islands === undefined) return "required";
  if (!isPlainObject(islands)) {
    throw new ResuxCompileError(
      `"islands" must be an object, but it is a ${Array.isArray(islands) ? "array" : typeof islands}. `
      + 'Set islands: { server: "required" } to render islands on the server, or islands: { server: "client-only" } '
      + "to serve every island from the browser.",
    );
  }
  const server = (islands as { server?: unknown }).server;
  if (server === undefined) return "required";
  if (server !== "required" && server !== "client-only") {
    throw new ResuxCompileError(
      `"islands.server" is ${JSON.stringify(server)}, which is not a value this build can act on. `
      + 'The accepted values are "required" (the default: islands are rendered on the server and a build that cannot '
      + 'compile one stops) and "client-only" (no island is rendered on the server).',
    );
  }
  return server;
}

/**
 * Whether the app has asked, in its own config, for islands that are never rendered on the server. This decides
 * rendering, not a failure path: the build writes no island renderer, ships no island server bundle, and records the
 * choice in the manifest so a deploy warns instead of refusing the artifact. A build that asked for server-rendered
 * islands stops when it cannot produce them, because serving the page with the island silently gone is a substitution
 * the user never asked for.
 */
function buildsWithoutIslandServerRendering(runtimeConfig: Record<string, unknown>): boolean {
  const islands = (runtimeConfig as ResuxConfig).islands;
  if (!isPlainObject(islands)) return false;
  return (islands as { server?: unknown }).server === "client-only";
}

/**
 * Whether the app uses the image pipeline, read from the project the build is compiling rather than from a list of
 * directories a deploy step guessed at.
 *
 * The deploy step used to decide this by grepping six roots - pages, components, layouts, islands, app.vue, error.vue -
 * for `useResuxImage`, `<ResuxImage>` or `resuxImage(`. A server route that renders images is none of those, so its app
 * deployed without the optimizer and the image endpoint answered 501 at request time, on a deploy that reported success.
 * The walk here is the project walk the content scan already runs: every source file the project holds, with the build
 * directories and node_modules left out for the reasons it prints.
 *
 * The names checked are the ones that make an image request at all, not the three the old grep happened to hold. The
 * media components are the common case and the one the grep could not see: a page whose only image is `<ResuxImg
 * width="64">` renders `<img src="/__resux/image?src=...&w=64">`, so it asks the endpoint for a transform, and a build
 * that recorded no image use for it deployed with no optimizer and answered 501 on every image on the page. `<ResuxImage>`
 * is not a component this framework ships - it is the name the old list carried - so matching only that list missed the
 * components the docs teach.
 *
 * The record is component-based plus endpoint-literal, and it is worth knowing what that does and does not see. It sees
 * every tag the compiler validates as an image, `useResuxImage`, and the literal `/__resux/image?` anywhere in a project
 * source - a URL that asks the endpoint for something, written by hand instead of rendered through a component. It does
 * not see a URL assembled at run time from pieces, and it does not see the generated-cache path, whose last segment is a
 * content hash nobody writes by hand. A false positive here costs the optimizer being carried, which is 19 MB; a false
 * negative costs images that answer 501 on a green deploy, so the record leans towards carrying.
 *
 * A walk that cannot read the whole project answers true. Carrying the optimizer for an app that does not need it costs
 * 19 MB; leaving it out for one that does leaves a dead endpoint behind a green deploy.
 */
function appUsesImagePipeline(appRoot: string): boolean {
  const { names, markers } = readAppSourceIdentifiers(appRoot, undefined, [IMAGE_ENDPOINT_LITERAL]);
  if (!names) return true;
  if (markers.has(IMAGE_ENDPOINT_LITERAL)) return true;
  if (names.has("useResuxImage") || names.has("ResuxImage") || names.has("resuxImage")) return true;
  // Every tag the compiler validates as an image, which is every tag the runtime renders through the builder.
  return [...MEDIA_IMAGE_TAGS].some((tag) => names.has(tag));
}

/**
 * Says, once per module, that a server module imports something by a name the build cannot see.
 *
 * A deployment carries the packages the build traced. `await import(name)` with a name built at run time is not one of
 * them: the bundler leaves the call as it is, the package is not copied, and the route answers 500 at request time on a
 * deploy that reported success. Nothing can be done for the module automatically - only the app knows which package a
 * computed name may reach - so the build says it at the one moment the developer is looking: when they built it.
 *
 * A literal `import("./thing.js")` is not this: the build follows it. Warning about those would make the line noise, and
 * a warning people learn to ignore is worse than none.
 */
function warnAboutServerImportsTheBuildCannotFollow(appRoot: string, files: string[]): void {
  for (const file of new Set(files)) {
    let source: string;
    try {
      source = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    if (!hasComputedImport(source, file)) {
      continue;
    }
    console.warn(
      `[resux] Warning: ${path.relative(appRoot, file).split(path.sep).join("/")} imports a module by a name built at run time, `
      + "so the build cannot tell which package it needs and a deployment will not carry it. Import it by a literal "
      + 'specifier, or add the package to the app\'s dependencies so it is installed where the route runs.',
    );
  }
}

/** Whether a module has a dynamic import or a require whose specifier is not a literal the build can follow. */
function hasComputedImport(source: string, fileName: string): boolean {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(node)
      && node.arguments.length > 0
      && !ts.isStringLiteral(node.arguments[0]!)
      && !ts.isNoSubstitutionTemplateLiteral(node.arguments[0]!)
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword
        || (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function normalizeConfiguredPackageList(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value
    .map((entry) => String(entry ?? "").trim())
    .filter((entry) => entry.length > 0))]
    .sort((left, right) => left.localeCompare(right));
}

function normalizeConfiguredPackageCssMap(config: ResuxPackagesConfig): Record<string, string[]> {
  const output: Record<string, string[]> = {};
  if (!config.css || typeof config.css !== "object" || Array.isArray(config.css)) {
    return output;
  }
  for (const [packageName, entries] of Object.entries(config.css)) {
    const normalizedPackageName = String(packageName || "").trim();
    if (!normalizedPackageName || !Array.isArray(entries)) {
      continue;
    }
    const normalizedEntries = [...new Set(entries
      .map((entry) => String(entry || "").trim())
      .filter((entry) => entry.length > 0))]
      .sort((left, right) => left.localeCompare(right));
    if (normalizedEntries.length > 0) {
      output[normalizedPackageName] = normalizedEntries;
    }
  }
  return output;
}

function canResolvePackageSpecifier(appRoot: string, specifier: string): boolean {
  try {
    require.resolve(specifier, { paths: [appRoot] });
    return true;
  } catch {
    return false;
  }
}

function createClientRuntimePackageRegistry(
  appRoot: string,
  configuredPackages: ResuxPackagesConfig,
  packageDiagnostics: PackageManifestEntry[],
): ClientRuntimePackageRegistry {
  const importers = new Set<string>();
  const declaredPackages = new Set<string>();
  const declaredModes = new Map<string, string>();
  const cssByPackage = normalizeConfiguredPackageCssMap(configuredPackages);
  const configuredModeMap = configuredPackages.mode && typeof configuredPackages.mode === "object" && !Array.isArray(configuredPackages.mode)
    ? configuredPackages.mode
    : {};
  const configuredLazy = normalizeConfiguredPackageList(configuredPackages.lazy);
  const configuredClientOnly = normalizeConfiguredPackageList(configuredPackages.clientOnly);

  for (const packageName of configuredLazy) {
    declaredPackages.add(packageName);
    importers.add(packageName);
  }
  for (const packageName of configuredClientOnly) {
    declaredPackages.add(packageName);
    importers.add(packageName);
  }
  for (const packageName of Object.keys(configuredModeMap)) {
    const normalizedPackageName = String(packageName || "").trim();
    if (!normalizedPackageName) {
      continue;
    }
    declaredPackages.add(normalizedPackageName);
    const mode = normalizeConfiguredPackageMode(configuredModeMap[normalizedPackageName], "ssr");
    if (mode !== "serverOnly") {
      importers.add(normalizedPackageName);
    }
  }
  for (const [packageName, cssEntries] of Object.entries(cssByPackage)) {
    declaredPackages.add(packageName);
    importers.add(packageName);
    for (const entry of cssEntries) {
      importers.add(entry);
    }
  }
  if (Array.isArray(configuredPackages.css)) {
    for (const entry of configuredPackages.css) {
      const normalized = String(entry || "").trim();
      if (!normalized) {
        continue;
      }
      importers.add(normalized);
    }
  }

  for (const packageEntry of packageDiagnostics) {
    declaredPackages.add(packageEntry.name);
    if (packageEntry.declaredMode) {
      declaredModes.set(packageEntry.name, packageEntry.declaredMode);
    }
    const includeImporter = packageEntry.declaredMode !== "serverOnly"
      && packageEntry.modes.some((mode) => mode !== "server");
    if (includeImporter) {
      importers.add(packageEntry.name);
      for (const specifier of packageEntry.specifiers) {
        const normalizedSpecifier = String(specifier || "").trim();
        if (!normalizedSpecifier || !isPackageSpecifier(normalizedSpecifier)) {
          continue;
        }
        importers.add(normalizedSpecifier);
        declaredPackages.add(normalizedSpecifier);
      }
    }
    for (const cssSpecifier of packageEntry.cssImports) {
      const normalizedCssSpecifier = String(cssSpecifier || "").trim();
      if (!normalizedCssSpecifier) {
        continue;
      }
      const cssOwner = normalizePackageName(normalizedCssSpecifier);
      if (!cssByPackage[cssOwner]) {
        cssByPackage[cssOwner] = [];
      }
      if (!cssByPackage[cssOwner].includes(normalizedCssSpecifier)) {
        cssByPackage[cssOwner].push(normalizedCssSpecifier);
      }
      importers.add(normalizedCssSpecifier);
    }
  }

  const resolvedImporters = [...importers]
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
    .filter((entry) => isPackageSpecifier(entry))
    .filter((entry) => canResolvePackageSpecifier(appRoot, entry))
    .sort((left, right) => left.localeCompare(right));

  const normalizedCssByPackage: Record<string, string[]> = {};
  for (const [packageName, entries] of Object.entries(cssByPackage)) {
    const normalizedEntries = [...new Set(entries
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0))]
      .sort((left, right) => left.localeCompare(right));
    if (normalizedEntries.length > 0) {
      normalizedCssByPackage[packageName] = normalizedEntries;
    }
  }

  // The client loader cannot read the app's packages config (it is not public runtime config), so the resolved mode of
  // every declared package travels with the generated registry. Without it a serverOnly package looks like a client
  // package whose importer went missing, and the user is told to install a package that is already installed.
  const modes: Record<string, string> = {};
  for (const packageName of [...declaredPackages].sort((left, right) => left.localeCompare(right))) {
    modes[packageName] = declaredModes.get(packageName) ?? resolveConfiguredPackageMode(packageName, configuredPackages);
  }

  return {
    importers: resolvedImporters,
    cssByPackage: normalizedCssByPackage,
    declared: [...declaredPackages].sort((left, right) => left.localeCompare(right)),
    modes,
  };
}

function normalizeConfiguredPackageMode(
  packageName: string,
  value: unknown,
  fallback: ResuxPackageMode = "ssr",
): ResuxPackageMode {
  // Through the shared reader: a mode the build cannot act on used to be read as "ssr", so a package meant for the
  // browser was bundled for the server and the warning then suggested the mode the project had already tried to set.
  return readOneOf(value, RESUX_PACKAGE_MODES, `packages.mode["${packageName}"]`, fallback);
}

function resolveConfiguredPackageMode(
  packageName: string,
  config: ResuxPackagesConfig,
): ResuxPackageMode {
  if (config.mode && typeof config.mode === "object" && !Array.isArray(config.mode)) {
    const direct = (config.mode as Record<string, unknown>)[packageName];
    if (direct) {
      return normalizeConfiguredPackageMode(packageName, direct, "ssr");
    }
  }
  const serverOnly = Array.isArray(config.serverOnly) ? config.serverOnly.map(String) : [];
  if (serverOnly.includes(packageName)) {
    return "serverOnly";
  }
  const clientOnly = Array.isArray(config.clientOnly) ? config.clientOnly.map(String) : [];
  if (clientOnly.includes(packageName)) {
    return "clientOnly";
  }
  return "ssr";
}

async function analyzePackageUsage(
  appRoot: string,
  sources: PackageSourceFileInput[],
  runtimeConfig: Record<string, unknown>,
): Promise<PackageManifestEntry[]> {
  const configuredPackages = readConfiguredPackages(runtimeConfig);
  const map = new Map<string, {
    files: Set<string>;
    modes: Set<PackageUsageMode>;
    dynamic: boolean;
    specifiers: Set<string>;
    cssImports: Set<string>;
    declaredMode: ResuxPackageMode;
    warnings: Set<string>;
  }>();
  const ignoredPackages = new Set(["resuxjs", "vue", "h3", "nitropack", "typescript"]);

  for (const entry of sources) {
    let sourceText = "";
    try {
      sourceText = await readFile(entry.file, "utf8");
    } catch {
      continue;
    }
    const imports = collectPackageImportsFromSource(sourceText);
    for (const imported of imports) {
      if (!isPackageSpecifier(imported.specifier)) {
        continue;
      }
      const packageName = normalizePackageName(imported.specifier);
      if (!packageName || ignoredPackages.has(packageName)) {
        continue;
      }
      const usage = map.get(packageName) ?? {
        files: new Set<string>(),
        modes: new Set<PackageUsageMode>(),
        dynamic: false,
        specifiers: new Set<string>(),
        cssImports: new Set<string>(),
        declaredMode: resolveConfiguredPackageMode(packageName, configuredPackages),
        warnings: new Set<string>(),
      };
      usage.files.add(normalizePath(path.relative(appRoot, entry.file)));
      usage.modes.add(entry.mode);
      usage.dynamic = usage.dynamic || imported.dynamic;
      usage.specifiers.add(imported.specifier);
      if (imported.css) {
        usage.cssImports.add(imported.specifier);
      }
      if (entry.mode === "server" && (usage.declaredMode === "clientOnly" || usage.declaredMode === "progressive")) {
        usage.warnings.add(`Package "${packageName}" is marked ${usage.declaredMode} but appears in server files.`);
      }
      if (entry.mode !== "server" && usage.declaredMode === "serverOnly") {
        usage.warnings.add(`Package "${packageName}" is marked serverOnly but appears in client files.`);
      }
      if (usage.declaredMode === "progressive" && entry.mode === "all") {
        usage.warnings.add(`Package "${packageName}" is marked progressive. Prefer loading it inside a client enhancement instead of setup-time imports.`);
      }
      if (
        entry.mode === "server"
        && usage.declaredMode === "ssr"
        && /(swiper|gsap|chart\.js|echarts|plyr|animejs|video\.js)/i.test(packageName)
      ) {
        usage.warnings.add(
          `Package "${packageName}" may be browser-only but is imported in server files. Consider packages.mode["${packageName}"] = "clientOnly" or "progressive".`,
        );
      }
      map.set(packageName, usage);
    }
  }

  // A package declared in packages config that no app file imports still produces a client chunk, and nothing said so:
  // `resux inspect packages` printed an empty list for it, so the validation step the docs recommend could not see it.
  const declaredOnly = new Set<string>();
  const configuredCssByPackage = normalizeConfiguredPackageCssMap(configuredPackages);
  const configuredModeMap = configuredPackages.mode && typeof configuredPackages.mode === "object" && !Array.isArray(configuredPackages.mode)
    ? configuredPackages.mode
    : {};
  const declaredNames = new Set<string>([
    ...normalizeConfiguredPackageList(configuredPackages.lazy),
    ...normalizeConfiguredPackageList(configuredPackages.clientOnly),
    ...(Array.isArray(configuredPackages.serverOnly) ? configuredPackages.serverOnly.map((entry) => String(entry ?? "")) : []),
    ...Object.keys(configuredModeMap),
    ...Object.keys(configuredCssByPackage),
  ]);
  for (const declaredName of declaredNames) {
    const name = declaredName.trim();
    if (!name || map.has(name)) {
      continue;
    }
    declaredOnly.add(name);
    // A declared package that is not installed has no chunk to emit: measured on 1.15.0, a declared but missing
    // package left only a registry entry in the runtime client and no chunk at all. Saying "its client chunk is
    // emitted" sent the reader looking for a file that was never written.
    const declaredInstalled = (() => {
      try {
        require.resolve(name, { paths: [appRoot] });
        return true;
      } catch {
        return false;
      }
    })();
    const declaredWarning = declaredInstalled
      ? `Package "${name}" is declared in packages config but no app file uses it. Its client chunk is emitted and no page loads it.`
      : `Package "${name}" is declared in packages config but is not installed, so nothing is emitted for it and no page can load it.`;
    map.set(name, {
      files: new Set<string>(),
      modes: new Set<PackageUsageMode>(),
      dynamic: false,
      specifiers: new Set<string>(),
      cssImports: new Set<string>(configuredCssByPackage[name] ?? []),
      declaredMode: resolveConfiguredPackageMode(name, configuredPackages),
      warnings: new Set<string>([declaredWarning]),
    });
    if (typeof console !== "undefined" && typeof console.warn === "function") {
      console.warn(
        `[resux] Warning: ${declaredWarning[0].toLowerCase()}${declaredWarning.slice(1)} `
        + (declaredInstalled ? "Remove it from packages config or use it." : "Install it or remove it from packages config."),
      );
    }
  }

  const output: PackageManifestEntry[] = [];
  for (const [name, usage] of map.entries()) {
    let missing = false;
    if (!declaredOnly.has(name)) {
      try {
        require.resolve(name, { paths: [appRoot] });
      } catch {
        missing = true;
        usage.warnings.add(`Package "${name}" is imported but not installed.`);
      }
    }
    output.push({
      name,
      specifiers: [...usage.specifiers].sort(compareStrings),
      files: [...usage.files].sort(compareStrings),
      modes: [...usage.modes].sort(compareStrings),
      dynamic: usage.dynamic,
      cssImports: [...usage.cssImports].sort(compareStrings),
      missing,
      declaredMode: usage.declaredMode,
      warnings: [...usage.warnings].sort(compareStrings),
    });
  }

  return output.sort((left, right) => left.name.localeCompare(right.name));
}

function dedupeImports(entries: Array<{ from: string; name: string; as?: string }>): Array<{ from: string; name: string; as?: string }> {
  const map = new Map<string, { from: string; name: string; as?: string }>();
  for (const entry of entries) {
    const key = `${entry.from}::${entry.name}::${entry.as ?? ""}`;
    map.set(key, entry);
  }
  return [...map.values()].sort((left, right) => {
    const leftKey = `${left.from}:${left.name}:${left.as ?? ""}`;
    const rightKey = `${right.from}:${right.name}:${right.as ?? ""}`;
    return leftKey.localeCompare(rightKey);
  });
}

async function discoverSupportTsFilesInDir(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...await discoverSupportTsFilesInDir(fullPath));
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      if (!/\.[cm]?[tj]s$/.test(entry.name)) {
        continue;
      }
      if (/\.d\.[cm]?[tj]s$/.test(entry.name)) {
        continue;
      }
      files.push(fullPath);
    }

    return files;
  } catch {
    return [];
  }
}

// Same method suffixes Nitro reads from file names (`hello.get.ts`, `upload.post.ts`).
const SERVER_FILE_METHOD_SUFFIX = /\.(get|post|put|delete|patch|head|options|connect|trace)$/;

async function discoverServerFiles(dir: string, routePrefix: string): Promise<Array<{ file: string; path: string; method?: string }>> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: Array<{ file: string; path: string; method?: string }> = [];

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        files.push(...await discoverServerFiles(fullPath, `${routePrefix}/${entry.name}`));
      } else if (entry.isFile() && /\.[cm]?[tj]s$/.test(entry.name)) {
        const baseName = entry.name.replace(/\.[cm]?[tj]s$/, "");
        const methodMatch = SERVER_FILE_METHOD_SUFFIX.exec(baseName);
        const name = methodMatch ? baseName.slice(0, methodMatch.index) : baseName;
        const segment = name === "index" ? "" : `/${name}`;
        files.push({
          file: fullPath,
          path: normalizeRoutePath(`${routePrefix}${segment}`),
          ...(methodMatch ? { method: methodMatch[1].toUpperCase() } : {})
        });
      }
    }

    return files.sort((a, b) => a.path.localeCompare(b.path) || (a.method ?? "").localeCompare(b.method ?? ""));
  } catch (error) {
    // Same rule as the page scan: a missing folder has no server routes, an unreadable one would build a server that
    // answers 404 for every API route it was supposed to have.
    if (isMissingPathError(error)) {
      return [];
    }
    throw new Error(
      `[resux] Cannot read ${dir}: the server route scan could not list it (${describeError(error)}). `
      + "A folder that cannot be read would build a server with no routes, so the build stops here.",
    );
  }
}

/**
 * A `.vue` file anywhere under `islands/` that is not under `islands/vue/` is never rendered as an island.
 *
 * Discovery reads `islands/vue`, and that is where the docs and the `<VueIsland>` warning both point, so a file at the
 * root of `islands/` - or in a sibling directory - builds, is served, and never mounts, with nothing said. That is the
 * same silent shape as an island that does not server render. This names the file and the path it would have to move to;
 * whether `islands/` itself should become a supported location is a documentation decision, not something this walk
 * should start doing quietly.
 */
async function warnOnMisplacedIslandFiles(root: string): Promise<void> {
  if (typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  const islandRoot = path.join(root, "islands");
  let entries: string[];
  try {
    entries = (await readdir(islandRoot, { recursive: true })) as string[];
  } catch {
    return;
  }
  for (const entry of entries) {
    const normalized = entry.replace(/\\/g, "/");
    // Case-folded, because discovery reads `islands/Vue` as well: a file under either spelling mounts, so neither warns.
    if (!normalized.endsWith(".vue") || normalized.split("/")[0].toLowerCase() === "vue") {
      continue;
    }
    const file = path.join(islandRoot, entry);
    console.warn(
      `[resux] Warning: ${path.relative(root, file).replace(/\\/g, "/")} is not rendered as an island. `
      + `Resux discovers islands under islands/vue, so this file would be one at islands/vue/${normalized}.`,
    );
  }
}

// The island folder is found by name, case-folded, because a project that writes `islands/Vue` means the same folder.
// On macOS and Windows that IS the folder Resux reads, so the same project mounted on a laptop and served nothing on
// Linux, where CI runs. Both spellings are read, and a name that two files produce is an error rather than a
// tie-break: one of the two would silently never render.
async function discoverIslandRoots(root: string): Promise<string[]> {
  const islandsRoot = path.join(root, "islands");
  let entries: { name: string; isDirectory(): boolean; isSymbolicLink(): boolean }[];
  try {
    entries = (await readdir(islandsRoot, { withFileTypes: true })) as unknown as {
      name: string;
      isDirectory(): boolean;
      isSymbolicLink(): boolean;
    }[];
  } catch (error) {
    if (isMissingPathError(error)) {
      return [];
    }
    throw new Error(
      `[resux] Cannot read ${islandsRoot}: the island scan could not list it (${describeError(error)}).`,
    );
  }
  const roots: string[] = [];
  for (const entry of entries) {
    if (entry.name.toLowerCase() !== "vue") {
      continue;
    }
    const candidate = path.join(islandsRoot, entry.name);
    if (entry.isDirectory()) {
      roots.push(candidate);
      continue;
    }
    // A symlinked island folder is how a project shares one islands tree between two apps, and it mounted before this
    // scan: `stat` follows the link, so the target decides whether it is a folder, not the entry type. A link that
    // points nowhere reads as a project without islands, the same as a missing folder.
    if (entry.isSymbolicLink()) {
      let target: Awaited<ReturnType<typeof stat>>;
      try {
        target = await stat(candidate);
      } catch (error) {
        // Only "there is nothing here" reads as a project without islands, which is what a dangling link meant before
        // this scan. A link that loops is a project that cannot build, and it said so before, so it still says so.
        if (isMissingPathError(error)) {
          continue;
        }
        throw new Error(
          `[resux] Cannot read ${candidate}: the island scan could not resolve the link (${describeError(error)}). `
          + "A link that cannot be read would build an app with no islands, so the build stops here.",
        );
      }
      if (!target.isDirectory()) {
        throw new Error(
          `[resux] Cannot read ${candidate}: islands/${entry.name} is a link to something that is not a folder. `
          + "An island folder has to be a folder, so the build stops here.",
        );
      }
      roots.push(candidate);
      continue;
    }
    // A plain file named `islands/vue` is a project that meant to have an island folder and does not. It failed the
    // build before this scan and says so here rather than reading as a project with no islands.
    throw new Error(
      `[resux] Cannot read ${candidate}: islands/${entry.name} is not a folder. `
      + "An island folder has to be a folder, so the build stops here.",
    );
  }
  return roots.sort(compareStrings);
}

async function discoverVueIslands(root: string): Promise<VueIslandRecord[]> {
  const records: VueIslandRecord[] = [];
  const fileByName = new Map<string, string>();
  for (const islandRoot of await discoverIslandRoots(root)) {
    for (const file of await discoverVueFiles(islandRoot)) {
      const relative = path.relative(islandRoot, file).replace(/\.vue$/, "");
      const name = pascalCase(relative);
      const first = fileByName.get(name);
      if (first) {
        throw new Error(
          `[resux] Two island files produce the island name ${name}: `
          + `${path.relative(root, first).replace(/\\/g, "/")} and ${path.relative(root, file).replace(/\\/g, "/")}. `
          + "An island mounts under the name its path produces, so two files cannot share one name. Rename or move one.",
        );
      }
      fileByName.set(name, file);
      records.push({ name, file });
    }
  }
  return records;
}

// An island's .vue template is compiled by the Vite plugin, so the build no longer bundles Vue's template compiler. A
// component that hands Vue a `template:` string needs that compiler, and without it the component fails in the browser
// rather than at build time. This names the file so the project hears about it here instead of in production.
//
// It reads the module's own syntax tree, not a pattern: `{ template: "..." }`, `{ 'template': "..." }`,
// `{ "template": "..." }` and `{ template /* why */ : "..." }` are the same property, and a pattern that keys on
// `template` followed by a colon and a quote misses three of those. It scans the islands tree, which is where an
// island's own modules live, and a .vue file's script blocks are parsed too: an island whose script builds a component
// with defineComponent({ template: "..." }) renders nothing for that component. A template string in a module outside
// the islands tree, or in a file nothing imports, is not reported: this decides per module, and a module nothing loads
// cannot put a hole in a page. It stops the build rather than warning, because the component it names cannot render
// anything at all, and a page with a hole in it is not a page that built.
function templateLiteralInitializer(node: ts.Expression): boolean {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node);
}

function hasTemplateStringComponent(fileName: string, source: string): boolean {
  const scriptKind = fileName.endsWith(".tsx") || fileName.endsWith(".jsx")
    ? ts.ScriptKind.TSX
    : fileName.endsWith(".js") || fileName.endsWith(".mjs")
      ? ts.ScriptKind.JS
      : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind);
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) {
      return;
    }
    if (ts.isPropertyAssignment(node) && templateLiteralInitializer(node.initializer)) {
      const name = node.name;
      const isTemplate =
        (ts.isIdentifier(name) && name.text === "template")
        || ((ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) && name.text === "template");
      if (isTemplate) {
        found = true;
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/** The script blocks of a .vue single-file component, in order. The template and style blocks are not JavaScript. */
function vueScriptBlocks(source: string): string[] {
  const blocks: string[] = [];
  let index = 0;
  while ((index = source.indexOf("<script", index)) !== -1) {
    const open = source.indexOf(">", index);
    if (open === -1) {
      break;
    }
    const close = source.indexOf("</script>", open);
    if (close === -1) {
      break;
    }
    blocks.push(source.slice(open + 1, close));
    index = close + "</script>".length;
  }
  return blocks;
}

function moduleHasTemplateStringComponent(fileName: string, source: string): boolean {
  if (!fileName.endsWith(".vue")) {
    return hasTemplateStringComponent(fileName, source);
  }
  return vueScriptBlocks(source).some((block) => hasTemplateStringComponent(`${fileName}.ts`, block));
}

async function failIslandRuntimeTemplates(root: string): Promise<void> {
  const islandRoot = path.join(root, "islands");
  let entries: string[];
  try {
    entries = (await readdir(islandRoot, { recursive: true })) as string[];
  } catch {
    return;
  }
  const offenders: string[] = [];
  for (const entry of entries) {
    const file = path.join(islandRoot, entry);
    if (!/\.(m?[jt]s|jsx|tsx|vue)$/.test(file) || /\.d\.ts$/.test(file)) continue;
    let source: string;
    try {
      source = await readFile(file, "utf8");
    } catch {
      continue;
    }
    if (!moduleHasTemplateStringComponent(file, source)) continue;
    offenders.push(path.relative(root, file));
  }
  if (offenders.length === 0) {
    return;
  }
  throw new ResuxCompileError(
    `[resux] ${offenders.join(", ")}: a component with a template string needs Vue's template compiler, which an island build does not include, so this component cannot render anything. Move the template into a .vue file or write a render function.`,
  );
}

async function findFirstExisting(files: string[]): Promise<string | null> {
  for (const file of files) {
    const found = await optionalFile(file);
    if (found) {
      return found;
    }
  }
  return null;
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}

async function optionalFile(file: string): Promise<string | null> {
  try {
    await readFile(file, "utf8");
    return file;
  } catch {
    return null;
  }
}

async function existsFile(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

function inferComponentName(root: string, file: string, componentDirs: string[] = []): string {
  const relative = normalizePath(path.relative(root, file));
  if (relative === "app.vue") {
    return "App";
  }
  const normalizedFile = normalizePath(path.resolve(file));
  for (const dir of componentDirs) {
    const normalizedDir = normalizePath(path.resolve(dir)) + "/";
    if (normalizedFile.startsWith(normalizedDir)) {
      const relToDir = normalizedFile.slice(normalizedDir.length).replace(/\.vue$/, "");
      const segments = relToDir.split("/").filter(Boolean);
      const parts: string[] = [];
      for (let i = 0; i < segments.length; i++) {
        const current = pascalCase(segments[i]);
        if (i < segments.length - 1) {
          const next = pascalCase(segments[i + 1]);
          if (next.toLowerCase().startsWith(current.toLowerCase())) {
            continue;
          }
        }
        parts.push(current);
      }
      return parts.join("");
    }
  }
  return pascalCase(path.basename(file, ".vue"));
}


function pascalCase(value: string): string {
  return value
    .replace(/\[[^\]]+\]/g, (match) => match.slice(1, -1))
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

function kebabCase(value: string): string {
  return value
    .replace(/\[[^\]]+\]/g, (match) => match.slice(1, -1))
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/\.global$/, "")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .join("-")
    .toLowerCase();
}

function normalizePath(value: string): string {
  return value.replaceAll("\\", "/");
}

function normalizeRoutePath(value: string): string {
  const normalized = value
    .replaceAll("\\", "/")
    .replace(/\.[cm]?[tj]s$/, "")
    .replace(/\[\.\.\.([A-Za-z0-9_]+)\]/g, ":$1*")
    .replace(/\[([A-Za-z0-9_]+)\]/g, ":$1")
    .replace(/\/index$/, "");

  return (`/${normalized}`.replace(/\/+/g, "/").replace(/\/$/, "")) || "/";
}

function collectRouteParams(routePath: string): string[] {
  return routePath
    .split("/")
    .filter((part) => part.startsWith(":"))
    .map((part) => part.slice(1).replace(/\*$/, ""));
}

function locationFromVueNode(file: string, node: VueCompilerNode): CompileErrorLocation {
  return {
    file,
    line: node.loc?.start?.line ?? 1,
    column: node.loc?.start?.column ?? 1
  };
}

function locationFromTsNode(file: string, sourceFile: ts.SourceFile, node: ts.Node): CompileErrorLocation {
  const nodeSourceFile = node.getSourceFile() ?? sourceFile;
  const position = nodeSourceFile.getLineAndCharacterOfPosition(node.getStart(nodeSourceFile));
  return {
    file,
    line: position.line + 1,
    column: position.character + 1
  };
}

function locationFromOffset(file: string, source: string, offset: number): CompileErrorLocation {
  const lines = source.slice(0, offset).split(/\r?\n/);
  return {
    file,
    line: lines.length,
    column: lines[lines.length - 1].length + 1
  };
}

export function resolveFileExtension(filePath: string): string {
  const ext = path.extname(filePath);
  if (ext) {
    return filePath;
  }
  const extensions = [".ts", ".js", ".vue", ".tsx", ".jsx", ".mjs", ".cjs"];
  for (const ext of extensions) {
    const candidate = filePath + ext;
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    for (const ext of extensions) {
      const candidate = path.join(filePath, "index" + ext);
      if (existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return filePath;
}

export function fileUrl(file: string): string {
  return pathToFileURL(file).href;
}

// Declared prop names and inheritAttrs, read from the script at compile time. A component tag's attributes
// that are not declared props fall through to the child's root element (Vue semantics). When the declared
// props cannot be resolved statically (an imported or computed props type), props is null and the runtime
// falls back to the by-name set (class, style, id, aria-*, data-*).
function readAttrFallthroughOptions(sf: ts.SourceFile): { props: string[] | null; inherit: boolean } {
  const props = new Set<string>();
  let known = true;
  let inherit = true;
  const typeMembers = (type: ts.TypeNode, seen: Set<string>): void => {
    if (ts.isTypeLiteralNode(type)) {
      for (const member of type.members) {
        if (member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) props.add(member.name.text);
        else known = false;
      }
      return;
    }
    if (ts.isParenthesizedTypeNode(type)) return typeMembers(type.type, seen);
    if (ts.isIntersectionTypeNode(type)) {
      for (const part of type.types) typeMembers(part, seen);
      return;
    }
    if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && !seen.has(type.typeName.text)) {
      const name = type.typeName.text;
      seen.add(name);
      let found = false;
      for (const statement of sf.statements) {
        if (ts.isInterfaceDeclaration(statement) && statement.name.text === name) {
          found = true;
          for (const member of statement.members) {
            if (member.name && (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name))) props.add(member.name.text);
            else known = false;
          }
          for (const heritage of statement.heritageClauses ?? []) {
            for (const parent of heritage.types) {
              if (ts.isIdentifier(parent.expression)) typeMembers(ts.factory.createTypeReferenceNode(parent.expression), seen);
              else known = false;
            }
          }
        } else if (ts.isTypeAliasDeclaration(statement) && statement.name.text === name) {
          found = true;
          typeMembers(statement.type, seen);
        }
      }
      if (!found) known = false;
      return;
    }
    known = false;
  };
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      const arg = node.arguments[0];
      if (name === "defineProps") {
        const type = node.typeArguments?.[0];
        if (type) typeMembers(type, new Set());
        else if (arg && ts.isArrayLiteralExpression(arg)) {
          for (const element of arg.elements) {
            if (ts.isStringLiteral(element)) props.add(element.text);
            else known = false;
          }
        } else if (arg && ts.isObjectLiteralExpression(arg)) {
          for (const property of arg.properties) {
            if (property.name && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) props.add(property.name.text);
            else known = false;
          }
        } else known = false; // bare defineProps(): the names are not written down, so they cannot be read
      } else if (name === "defineModel") {
        props.add(arg && ts.isStringLiteral(arg) ? arg.text : "modelValue");
      } else if (name === "defineOptions" && arg && ts.isObjectLiteralExpression(arg)) {
        for (const property of arg.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "inheritAttrs" && property.initializer.kind === ts.SyntaxKind.FalseKeyword) inherit = false;
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { props: known ? [...props] : null, inherit };
}
