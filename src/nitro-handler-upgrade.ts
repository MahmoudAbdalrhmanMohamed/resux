import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

// Resux versions before the in-process fetch change generated this handler (sha256 of the file, line endings
// normalized to LF). Only a file that matches exactly is replaced, so a handler the user edited is never touched.
const LEGACY_NITRO_HANDLER_HASHES = new Set([
  "1e9bd18b0d1ed2722595f0ef85461bdcaeb14cb78d4f1311964f3c9129376bc3",
]);

export async function upgradeLegacyNitroHandler(file: string, current: string): Promise<boolean> {
  const existing = (await readFile(file, "utf8")).replaceAll("\r\n", "\n");
  const digest = createHash("sha256").update(existing).digest("hex");
  if (!LEGACY_NITRO_HANDLER_HASHES.has(digest)) {
    return false;
  }
  await writeFile(file, current, "utf8");
  return true;
}

// Both paths in full: the Halal guard's entry is part of what a config has to keep, and a helper that assembles the
// path from a directory and a basename leaves no string in the file that says so.
//
// This is the helper the Nitro config generator writes into a new project's nitro.config.ts, so a scaffolded project
// carries it from the start and prepare has nothing to add.
const TEMPLATE_GENERATED_PLUGINS_HELPER = `function getResuxGeneratedPlugins(): string[] {
  const files = ["resux-halal-guard.ts", "resux-public-range.ts"].map((name) => path.resolve(".resux-nitro/plugins", name));
  return files.filter((file) => existsSync(file));
}`;

// The helper this function wrote before the generator shipped one. A project prepared by an earlier version carries
// it; it registers the same two plugins, so it is recognised and left as it is.
const GENERATED_PLUGINS_HELPER = `function getResuxGeneratedPlugins(): string[] {
  return [".resux-nitro/plugins/resux-halal-guard.ts", ".resux-nitro/plugins/resux-public-range.ts"]
    .map((file) => path.resolve(file))
    .filter((file) => existsSync(file));
}`;

// The helper this function wrote before ranged requests existed. A project scaffolded then still carries it, and it
// lists one plugin, so it is replaced rather than left behind: the range plugin would never be registered otherwise.
const LEGACY_GENERATED_PLUGINS_HELPER = `function getResuxGeneratedPlugins(): string[] {
  const file = path.resolve(".resux-nitro/plugins/resux-halal-guard.ts");
  return existsSync(file) ? [file] : [];
}`;

// Registers the framework's generated plugins in a config that still lists only server/plugins.
//
// This edits a file the user owns, so it only ever replaces text it wrote itself: an exact match for the helper this
// function generated before, or an exact match for the one it generates now. A config that registers the helper but
// not in either shape has been edited, and it is left alone and named out loud rather than matched loosely, because
// the cost of guessing is a silently unregistered plugin and a feature that looks broken for no visible reason.
export function withResuxGeneratedPlugins(
  source: string,
  warn: (message: string) => void = (message) => console.warn(message),
): string {
  // A config checked out or saved with CRLF line endings has to match the same shapes, and the helper spans lines, so
  // the text is matched with LF and the file's own endings are restored before it is written back.
  const usesCrlf = source.includes("\r\n");
  const text = usesCrlf ? source.replaceAll("\r\n", "\n") : source;
  const result = withResuxGeneratedPluginsLf(text, warn);
  return usesCrlf ? result.replaceAll("\n", "\r\n") : result;
}

function withResuxGeneratedPluginsLf(
  source: string,
  warn: (message: string) => void,
): string {
  if (source.includes(TEMPLATE_GENERATED_PLUGINS_HELPER) || source.includes(GENERATED_PLUGINS_HELPER)) {
    return source;
  }
  if (source.includes(LEGACY_GENERATED_PLUGINS_HELPER)) {
    return source.replace(LEGACY_GENERATED_PLUGINS_HELPER, TEMPLATE_GENERATED_PLUGINS_HELPER);
  }
  if (source.includes("getResuxGeneratedPlugins")) {
    warn(
      "nitro.config.ts registers getResuxGeneratedPlugins in a shape this build does not recognise, so it was left as it is. "
      + "The public-asset range plugin is not registered and ranged requests will be served whole. "
      + "Add \"resux-public-range.ts\" to that helper to restore it.",
    );
    return source;
  }
  // A line match rather than a regular expression: the same question, answered without a pattern that can backtrack.
  const pluginsLine = source.split(/\r?\n/).find((line) => line.trim() === "plugins: getServerPlugins(),");
  if (!pluginsLine) {
    return source;
  }
  const helper = `${TEMPLATE_GENERATED_PLUGINS_HELPER}\n\n`;
  const withPlugins = source.replace(pluginsLine, "plugins: [...getResuxGeneratedPlugins(), ...getServerPlugins()],");
  return withPlugins.replace(/^export\s+default\s/m, `${helper}export default `);
}

// Module-contributed route handlers live in a managed block at the top of the Nitro handlers array, ahead of the Resux
// catch-all. The block is rebuilt from the `nitro:handlers` hook on every build, so it always matches the modules that
// are active in this build and never accumulates entries from a module the app removed.
export type NitroHandlerContribution = { route: string; handler: string; method?: string };

const MODULE_HANDLERS_BLOCK = /^[ \t]*\/\/ resux:module-handlers:start[\s\S]*?\/\/ resux:module-handlers:end\n/m;

export function withModuleHandlers(source: string, entries: NitroHandlerContribution[]): string {
  const block = entries.length === 0
    ? ""
    : `    // resux:module-handlers:start\n${entries.map((entry) => `    ${JSON.stringify(entry)},\n`).join("")}    // resux:module-handlers:end\n`;
  if (MODULE_HANDLERS_BLOCK.test(source)) {
    if (block) {
      return source.replace(MODULE_HANDLERS_BLOCK, block);
    }
    // Removing the block leaves the blank line it was inserted after, so close that gap too.
    return source.replace(MODULE_HANDLERS_BLOCK, "").replace(/(handlers:\s*\[)\n\n/m, "$1\n");
  }
  if (!block) {
    return source;
  }
  return source.replace(/^(\s*)handlers:\s*\[/m, (match) => `${match}\n${block}`);
}

// Nitro serves the first match, so a second module on the same route would be dead and which one wins would depend on
// module order. Fail the build instead of picking a winner silently.
export function assertUniqueModuleHandlers(entries: NitroHandlerContribution[]): void {
  const owners = new Map<string, string>();
  for (const entry of entries) {
    const key = `${(entry.method ?? "").toLowerCase()} ${entry.route}`;
    const existing = owners.get(key);
    if (existing !== undefined) {
      throw new Error(
        `Two modules registered the Nitro route ${entry.method ? `${entry.method.toUpperCase()} ` : ""}${entry.route}: `
        + `${existing} and ${entry.handler}. A route can have one handler; remove or rename one.`,
      );
    }
    owners.set(key, entry.handler);
  }
}
