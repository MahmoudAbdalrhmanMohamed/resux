import type {
  PagesExtender,
  ResuxComponentInput,
  ResuxComponentsDirInput,
  ResuxImportInput,
  ResuxModuleContext,
  ResuxPluginInput,
  ResuxRouteMiddlewareInput,
  ResuxServerHandlerInput,
  ResuxTemplateInput,
  ResuxTypeTemplateInput,
  ViteConfigExtender,
  NitroConfigExtender
} from "../core/module-container.js";

export interface ResuxModuleMeta {
  name?: string;
  configKey?: string;
}

export interface ResuxModuleDefinition<TOptions = Record<string, unknown>> {
  meta?: ResuxModuleMeta;
  defaults?: TOptions;
  setup: (options: TOptions, resux: ResuxModuleContext) => void | Promise<void>;
}

// Constructed on first use rather than at import time. A client component that reaches this module only needs
// defineResuxModule, and a static `import { AsyncLocalStorage } from "node:async_hooks"` puts a Node builtin in the
// browser graph, where the bundler externalizes it and the console fills with "externalized for browser compatibility".
// process.getBuiltinModule is Node-only, so in a browser bundle this returns null and the context helpers run without a
// store instead of dragging the builtin in. src/runtime/index.ts reads async_hooks the same way.
type KitContextStorage = {
  run: <T>(context: ResuxModuleContext, callback: () => T) => T;
  getStore: () => ResuxModuleContext | undefined;
};

let kitContextStorage: KitContextStorage | null | undefined;

function createKitContextStorage(): KitContextStorage | null {
  const maybeProcess = typeof process !== "undefined"
    ? process as typeof process & { getBuiltinModule?: (id: string) => unknown }
    : undefined;
  const getBuiltinModule = maybeProcess?.getBuiltinModule;
  if (typeof getBuiltinModule !== "function") {
    return null;
  }
  try {
    const asyncHooks = getBuiltinModule.call(maybeProcess, "node:async_hooks") as {
      AsyncLocalStorage?: new () => KitContextStorage;
    } | undefined;
    const AsyncLocalStorage = asyncHooks?.AsyncLocalStorage;
    return AsyncLocalStorage ? new AsyncLocalStorage() : null;
  } catch {
    return null;
  }
}

function getKitContextStorage(): KitContextStorage | null {
  if (kitContextStorage === undefined) {
    kitContextStorage = createKitContextStorage();
  }
  return kitContextStorage;
}

export function withResuxKitContext<T>(context: ResuxModuleContext, run: () => Promise<T> | T): Promise<T> | T {
  const storage = getKitContextStorage();
  // Without a store the context cannot be carried, so the work still runs: refusing here would break a browser surface
  // that only uses the definition helpers.
  return storage ? storage.run(context, run) : run();
}

export function defineResuxModule<TOptions = Record<string, unknown>>(module: ResuxModuleDefinition<TOptions>): ResuxModuleDefinition<TOptions> {
  return module;
}

export function addComponent(component: ResuxComponentInput | string): void {
  useContext("addComponent").addComponent(component);
}

export function addComponentsDir(dir: ResuxComponentsDirInput | string): void {
  useContext("addComponentsDir").addComponentsDir(dir);
}

export function addImports(imports: ResuxImportInput | ResuxImportInput[]): void {
  useContext("addImports").addImports(imports);
}

export function addImportsDir(dir: string): void {
  useContext("addImportsDir").addImportsDir(dir);
}

export function addPlugin(plugin: ResuxPluginInput | string): void {
  useContext("addPlugin").addPlugin(plugin);
}

export function addRouteMiddleware(middleware: ResuxRouteMiddlewareInput): void {
  useContext("addRouteMiddleware").addRouteMiddleware(middleware);
}

export function addServerHandler(handler: ResuxServerHandlerInput): void {
  useContext("addServerHandler").addServerHandler(handler);
}

export function addServerPlugin(plugin: string): void {
  useContext("addServerPlugin").addServerPlugin(plugin);
}

export function addTemplate(template: ResuxTemplateInput): void {
  useContext("addTemplate").addTemplate(template);
}

export function addTypeTemplate(template: ResuxTypeTemplateInput): void {
  useContext("addTypeTemplate").addTypeTemplate(template);
}

export function extendPages(extender: PagesExtender): void {
  useContext("extendPages").extendPages(extender);
}

export function extendRuntimeConfig(config: Record<string, unknown>): void {
  useContext("extendRuntimeConfig").extendRuntimeConfig(config);
}

export function extendViteConfig(extender: ViteConfigExtender): void {
  useContext("extendViteConfig").extendViteConfig(extender);
}

export function extendNitroConfig(extender: NitroConfigExtender): void {
  useContext("extendNitroConfig").extendNitroConfig(extender);
}

export function addVitePlugin(plugin: unknown): void {
  useContext("addVitePlugin").addVitePlugin(plugin);
}

export function addRouteRule(path: string, rule: Record<string, unknown>): void {
  useContext("addRouteRule").addRouteRule(path, rule);
}

export function addPrerenderRoutes(route: string | string[]): void {
  useContext("addPrerenderRoutes").addPrerenderRoutes(route);
}

function useContext(api: string): ResuxModuleContext {
  const context = getKitContextStorage()?.getStore();
  if (!context) {
    throw new Error(`Resux Kit "${api}" was called outside of a module setup context.`);
  }
  return context;
}
