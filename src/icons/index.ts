// The Node entry registers the disk and offline loaders the resolver asks for; the browser entry never imports this file.
import { registerNodeIconSources } from "./node-sources.js";
import { defineResuxModule, addVitePlugin } from "../kit/index.js";
import { DEFAULT_CUSTOM_COLLECTIONS_DIR, DEFAULT_ICON_API_PROVIDER, DEFAULT_ICON_SIZE } from "./constants.js";
import { normalizeIconApiProvider } from "./normalize.js";
import { iconRegistry } from "./registry.js";
import { createIconsVitePlugin } from "./transform.js";
import type { IconMode, ResuxIconsConfig } from "./types.js";

export interface ResuxIconsModuleOptions extends ResuxIconsConfig {}

/** @internal */
export function defineIconCollections(collections: string[]): ResuxIconsModuleOptions {
  return { collections };
}

// Re-export modular subsystem interfaces and functions
export { iconRegistry, iconAliases, registerStaticIcon, getStaticIcon } from "./registry.js";
export type { IconData, IconPathData, IconProps, IconMode, IconLoadingMode, ResuxIconsConfig } from "./types.js";
export { normalizeIconApiProvider, parseIconName, stripTrailingSlashes } from "./normalize.js";
export { fetchIconifyIcon } from "./api-fetcher.js";
export { resolveIconSync, resolveIconAsync } from "./resolver.js";
export { loadLocalSvgIcon, loadLocalSvgIconSync, clearLocalSvgCache } from "./local-svg.js";
export { loadOfflineIcon, registerOfflineCollection, clearOfflineCollectionCache } from "./offline-loader.js";
export { renderCssMaskIcon, buildCssMaskStyle, svgToDataUri, iconDataToSvgString } from "./css-mode.js";
export { renderSvgIcon } from "./svg-mode.js";
export { transformStaticIcons, createIconsVitePlugin } from "./transform.js";
export { Icon, ResuxIcon } from "./component.js";

registerNodeIconSources();

if (typeof globalThis !== "undefined") {
  (globalThis as any).__RESUX_ICON_REGISTRY__ = iconRegistry;
}

export default /* @__PURE__ */ defineResuxModule<ResuxIconsModuleOptions>({
  defaults: {
    collections: [],
    component: "Icon",
    mode: "svg" as IconMode,
    ssr: true,
    apiProvider: DEFAULT_ICON_API_PROVIDER,
    lazy: false,
    // defaultSize is deliberately not a module default: createModuleOptions merges `defaults` into the options the
    // module receives, so a default here is indistinguishable from a value the project set, and the template renderer
    // must not treat an unconfigured project as having chosen a size. The internal fallback below still applies.
    aliases: {},
    customCollectionsDir: DEFAULT_CUSTOM_COLLECTIONS_DIR,
  },
  setup(options, resux) {
    const collections = Array.isArray(options.collections)
      ? [...new Set(options.collections.map((entry) => String(entry).trim()).filter(Boolean))]
      : [];

    const normalizedConfig: ResuxIconsConfig = {
      component: typeof options.component === "string" ? options.component : "Icon",
      collections,
      mode: options.mode || "svg",
      ssr: options.ssr !== false,
      apiProvider: normalizeIconApiProvider(options.apiProvider),
      lazy: options.lazy === true,
      defaultSize: options.defaultSize || DEFAULT_ICON_SIZE,
      aliases: options.aliases || {},
      customCollectionsDir: options.customCollectionsDir || DEFAULT_CUSTOM_COLLECTIONS_DIR,
    };

    // Publish a defaultSize only when the project set one. The module's own default (DEFAULT_ICON_SIZE) is what the
    // static transform has always used, but the runtime template renderer treats a published value as the project's
    // choice, so publishing the default would resize every icon in every app that never asked for a size.
    const publicIconsConfig: ResuxIconsConfig = { ...normalizedConfig };
    if (options.defaultSize === undefined || options.defaultSize === null || options.defaultSize === "") {
      delete publicIconsConfig.defaultSize;
    }

    resux.extendRuntimeConfig({
      public: {
        icons: publicIconsConfig,
      },
    });

    try {
      addVitePlugin(createIconsVitePlugin(normalizedConfig));
    } catch {
      // If outside Vite context, ignore
    }
  },
});
