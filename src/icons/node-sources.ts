import { loadLocalSvgIcon, loadLocalSvgIconSync } from "./local-svg.js";
import { loadOfflineIcon } from "./offline-loader.js";
import { registerIconNodeSources } from "./sources.js";

// Imported by the Node entry only. The browser entry never reaches this file, which is what keeps node:fs,
// node:fs/promises, node:path and node:module out of the client graph.
registerIconNodeSources({ loadLocalSvgIcon, loadLocalSvgIconSync, loadOfflineIcon });
