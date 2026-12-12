import { loadLocalSvgIcon, loadLocalSvgIconSync } from "./local-svg.js";
import { loadOfflineIcon } from "./offline-loader.js";
import { registerIconNodeSources } from "./sources.js";

// Imported by the Node entries only. The browser entry never reaches this file, which is what keeps node:fs,
// node:fs/promises, node:path and node:module out of the client graph.
//
// This is a function, called by each Node entry, and not a module that registers itself on import: the package is
// marked sideEffects: false, so the bundler dropped a bare `import "./node-sources.js"` from the published build and
// the loaders were never registered. A call cannot be dropped.
export function registerNodeIconSources(): void {
  registerIconNodeSources({ loadLocalSvgIcon, loadLocalSvgIconSync, loadOfflineIcon });
}
