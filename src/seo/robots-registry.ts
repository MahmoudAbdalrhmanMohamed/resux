/**
 * robots.txt has one writer: `resux:seo`. A module that wants lines in the file hands them to that writer here, so
 * two modules can never overwrite each other's version of the file.
 *
 * State is keyed by the build directory of the app, because one process can build more than one app (tests do).
 */
export interface RobotsGroup {
  userAgent: string;
  allow?: string[];
  disallow?: string[];
}

interface RobotsRegistryEntry {
  writerActive: boolean;
  groups: Map<string, RobotsGroup[]>;
}

const registry = new Map<string, RobotsRegistryEntry>();

const entryFor = (buildDir: string): RobotsRegistryEntry => {
  let entry = registry.get(buildDir);
  if (!entry) {
    entry = { writerActive: false, groups: new Map() };
    registry.set(buildDir, entry);
  }
  return entry;
};

/** Called by the module that writes robots.txt, so contributors know not to write the file themselves. */
export function claimRobotsWriter(buildDir: string): void {
  entryFor(buildDir).writerActive = true;
}

export function hasRobotsWriter(buildDir: string): boolean {
  return registry.get(buildDir)?.writerActive === true;
}

/** Replaces what `source` contributed before, so a repeated setup does not stack duplicate groups. */
export function contributeRobotsGroups(buildDir: string, source: string, groups: RobotsGroup[]): void {
  entryFor(buildDir).groups.set(source, groups);
}

export function readRobotsGroups(buildDir: string): RobotsGroup[] {
  const entry = registry.get(buildDir);
  return entry ? [...entry.groups.values()].flat() : [];
}
