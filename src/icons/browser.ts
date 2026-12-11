import { iconRegistry } from "./registry.js";

// The browser entry for `resuxjs/icons`. It carries the surface a client component needs and nothing that reaches
// Node: the disk and offline loaders live behind the Node entry, so the client graph imports no node: builtin and a
// build no longer prints an externalization warning for the icons files.
export { iconRegistry, iconAliases, registerStaticIcon, getStaticIcon } from "./registry.js";
export type { IconData, IconPathData, IconProps, IconMode, IconLoadingMode, ResuxIconsConfig } from "./types.js";
export { normalizeIconApiProvider, parseIconName, stripTrailingSlashes } from "./normalize.js";
export { fetchIconifyIcon } from "./api-fetcher.js";
export { resolveIconSync, resolveIconAsync } from "./resolver.js";
export { renderCssMaskIcon, buildCssMaskStyle, svgToDataUri, iconDataToSvgString } from "./css-mode.js";
export { renderSvgIcon } from "./svg-mode.js";
export { Icon, ResuxIcon } from "./component.js";

if (typeof globalThis !== "undefined") {
  (globalThis as any).__RESUX_ICON_REGISTRY__ = iconRegistry;
}
