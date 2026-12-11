import type { IconData } from "./types.js";

// The resolver runs in both the browser and Node, and the two loaders it can fall back to only exist in Node: reading a
// custom SVG collection from disk and resolving an installed @iconify-json package. Importing those from the resolver
// put node:fs, node:fs/promises, node:path and node:module into the client graph, which Vite externalized with a warning
// on every build. The resolver asks this registry instead, and the Node entry registers the loaders.
export interface IconNodeSources {
  loadLocalSvgIcon?: (name: string, dir?: string) => Promise<IconData | null>;
  loadLocalSvgIconSync?: (name: string, dir?: string) => IconData | null;
  loadOfflineIcon?: (prefix: string, name: string) => IconData | null;
}

const registered: IconNodeSources = {};

export function registerIconNodeSources(sources: IconNodeSources): void {
  Object.assign(registered, sources);
}

export function iconNodeSources(): IconNodeSources {
  return registered;
}
