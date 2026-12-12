import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchIconifyIcon } from "./api-fetcher.js";
import { parseIconName } from "./normalize.js";
import { getStaticIcon, iconAliases, registerStaticIcon } from "./registry.js";
import type { IconData, ResuxIconsConfig } from "./types.js";

// A collection the config names is a promise: the app asked for `collections: ["mdi", ...]`, so an `<Icon name="mdi:home">`
// in its templates has to render. The build resolves icons while it compiles each template, and that resolution is
// synchronous, so it can only see the built-in set and whatever @iconify-json package is installed. Everything else
// became a placeholder with a console warning, which is how a page of five cards ends up with two empty icons and a
// green build.
//
// This runs before any template compiles: it finds the statically named icons in the app's own templates, and for the
// ones in a collection the config names that nothing local can answer, it fetches the icon once and registers it, so the
// synchronous compile finds it. An icon from a collection the config does not name is left to the runtime exactly as
// before, and a configured collection whose icon cannot be fetched stops the build, naming the collection and the
// package that would have provided it offline.

const ICON_TAG_NAME = /<(?:ResuxIcon|Icon|NuxtIcon)\b[^>]*?(?<!:)name\s*=\s*["']([^"']+)["']/g;
const TEMPLATE_EXTENSIONS = new Set([".vue", ".html"]);
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".output",
  ".resux",
  ".resux-nitro",
  ".nitro",
  "dist",
  ".nuxt",
]);

/** The statically named icons a template asks for. A name that arrives through a binding is not knowable here. */
export function collectStaticIconNames(source: string): string[] {
  const names: string[] = [];
  for (const match of source.matchAll(ICON_TAG_NAME)) {
    const name = (match[1] ?? "").trim();
    if (name) {
      names.push(name);
    }
  }
  return names;
}

async function collectTemplateFiles(directory: string, found: string[] = []): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith(".")) {
        continue;
      }
      await collectTemplateFiles(path.join(directory, entry.name), found);
      continue;
    }
    if (TEMPLATE_EXTENSIONS.has(path.extname(entry.name))) {
      found.push(path.join(directory, entry.name));
    }
  }
  return found;
}

/**
 * Fetches and registers every icon in a configured collection that the build cannot resolve locally. Throws when one of
 * them cannot be fetched, because a configured collection that silently renders placeholders is the defect this exists
 * to stop.
 */
export interface BundleConfiguredCollectionIconsOptions {
  /**
   * Where fetched icons are kept between builds, usually `<buildDir>/icons-cache`. The build fetches one icon per
   * request, about 125 ms each, and an in-memory map dies with the process, so without a disk cache a page of thirty
   * icons pays four seconds and needs the network on every build. Delete this directory to make the next build fetch
   * everything again; that is the whole reset, and the build log says where it is when it uses it.
   */
  cacheDir?: string;
  /** Injected in tests. */
  fetchIcon?: typeof fetchIconifyIcon;
}

const CACHE_FILE_EXTENSION = ".json";

function cacheFileFor(cacheDir: string, prefix: string, name: string): string {
  return path.join(cacheDir, encodeURIComponent(prefix), `${encodeURIComponent(name)}${CACHE_FILE_EXTENSION}`);
}

async function readCachedIcon(cacheDir: string, prefix: string, name: string): Promise<IconData | null> {
  try {
    const raw = await readFile(cacheFileFor(cacheDir, prefix, name), "utf8");
    const parsed = JSON.parse(raw) as IconData;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeCachedIcon(cacheDir: string, prefix: string, name: string, data: IconData): Promise<void> {
  const file = cacheFileFor(cacheDir, prefix, name);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(data), "utf8");
  } catch {
    // A cache that cannot be written is a slower build, not a failed one.
  }
}

export async function bundleConfiguredCollectionIcons(
  appRoot: string,
  config: ResuxIconsConfig,
  options: BundleConfiguredCollectionIconsOptions = {},
): Promise<void> {
  const fetchIcon = options.fetchIcon ?? fetchIconifyIcon;
  const cacheDir = options.cacheDir;
  const collections = new Set(
    (config.collections ?? []).map((entry) => String(entry).trim().toLowerCase()).filter(Boolean),
  );
  if (collections.size === 0) {
    return;
  }
  const names = new Set<string>();
  for (const file of await collectTemplateFiles(appRoot)) {
    const source = await readFile(file, "utf8").catch(() => "");
    for (const name of collectStaticIconNames(source)) {
      names.add(name);
    }
  }
  if (names.size === 0) {
    return;
  }
  const aliases = { ...iconAliases, ...config.aliases };
  const unresolved = new Map<string, Set<string>>();
  let fetched = 0;
  let fromCache = 0;
  for (const rawName of [...names].sort((left, right) => left.localeCompare(right))) {
    if (getStaticIcon(rawName)) {
      continue;
    }
    const parsed = parseIconName(rawName, aliases, config.collections);
    if (!parsed || !collections.has(parsed.prefix.toLowerCase())) {
      // Not a configured collection: the runtime keeps the behaviour it has today.
      continue;
    }
    const cached = cacheDir ? await readCachedIcon(cacheDir, parsed.prefix, parsed.name) : null;
    if (cached) {
      registerStaticIcon(rawName, cached);
      registerStaticIcon(`${parsed.prefix}:${parsed.name}`, cached);
      fromCache += 1;
      continue;
    }
    const data = await fetchIcon(rawName, config.apiProvider);
    if (data) {
      registerStaticIcon(rawName, data);
      registerStaticIcon(`${parsed.prefix}:${parsed.name}`, data);
      if (cacheDir) {
        await writeCachedIcon(cacheDir, parsed.prefix, parsed.name, data);
      }
      fetched += 1;
      continue;
    }
    const forPrefix = unresolved.get(parsed.prefix) ?? new Set<string>();
    forPrefix.add(parsed.name);
    unresolved.set(parsed.prefix, forPrefix);
  }
  if (unresolved.size > 0) {
    const detail = [...unresolved.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([prefix, missing]) => `"${prefix}" (${[...missing].sort((left, right) => left.localeCompare(right)).join(", ")})`)
      .join("; ");
    throw new Error(
      `[resux:icons] These icons are in collections this project configures, and could not be resolved: ${detail}. `
      + "The build fetches a configured collection's icons, so this is either a name that does not exist in the "
      + "collection or a build with no access to the icon API. Fix the name, or install the collection package "
      + `(@iconify-json/${[...unresolved.keys()][0]}) so the icons resolve offline.`,
    );
  }
  if (fetched > 0 || fromCache > 0) {
    const where = cacheDir && fetched > 0 ? ` (cache: ${path.relative(appRoot, cacheDir)})` : "";
    const what = fetched > 0 && fromCache > 0
      ? `fetched ${fetched} icon(s) and resolved ${fromCache} from the cache`
      : fetched > 0
        ? `fetched ${fetched} icon(s)`
        : `resolved ${fromCache} icon(s) from the cache`;
    console.log(`[resux:icons] ${what} for configured collection(s) at build time${where}`);
  }
}
