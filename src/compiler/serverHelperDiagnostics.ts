import { createRequire } from "node:module";
import path from "node:path";

const h3NamesByRoot = new Map<string, Set<string>>();
const warnedHelpers = new Set<string>();

/** Test hook: the warning is once per file per identifier per process. */
export function resetUnsupportedHelperWarnings(): void {
  warnedHelpers.clear();
}

/**
 * h3 is the library Resux server handlers look like, so its export list is the exact
 * migration trap: a developer types a name that works in h3/Nitro, it is not defined at
 * handler scope, and the only symptom is a ReferenceError and a 500 page. Derive the
 * candidates from h3 itself so the check does not rot as h3 adds or drops exports.
 */
export function collectH3ExportNames(root: string): Set<string> {
  const cached = h3NamesByRoot.get(root);
  if (cached) {
    return cached;
  }
  // The app's own install first: it is the h3 the app's handlers see. A layout that keeps it out of the app root -
  // pnpm's store, a strict installer - leaves nothing to read there, and an empty candidate set silently turns this
  // diagnostic off, which is the failure it exists to catch. The framework's own h3 is the fallback for the reason
  // #759 falls back to the framework's Nitro: the export names are the same across the major both installs share.
  const names = readH3ExportNames(() => createRequire(path.join(root, "package.json"))("h3"))
    ?? readH3ExportNames(() => createRequire(import.meta.url)("h3"))
    ?? new Set<string>();
  h3NamesByRoot.set(root, names);
  return names;
}

function readH3ExportNames(load: () => unknown): Set<string> | null {
  try {
    const h3 = load() as Record<string, unknown>;
    const names = new Set<string>(Object.keys(h3));
    return names.size > 0 ? names : null;
  } catch {
    return null;
  }
}

export interface UnsupportedHelperOptions {
  file: string;
  source: string;
  provided: string[];
  declared: Set<string>;
  h3Names: Set<string>;
}

/**
 * Warn once per file for each h3 helper a handler uses that Resux does not define at
 * handler scope. A name the file imports or declares itself is not a candidate, and the
 * names Resux does provide are excluded, so an ordinary typo'd local variable never
 * warns: that code throws loudly at request time on its own.
 */
export function warnUnsupportedHelperGlobals(options: UnsupportedHelperOptions): void {
  const { file, source, provided, declared, h3Names } = options;
  if (h3Names.size === 0) {
    return;
  }
  const providedSet = new Set(provided);
  const shown = normalizeShownPath(file);
  const supported = provided.slice().sort((a, b) => a.localeCompare(b)).join(", ");

  for (const name of h3Names) {
    if (providedSet.has(name) || declared.has(name) || warnedHelpers.has(`${file}:${name}`)) {
      continue;
    }
    if (!new RegExp(`\\b${name}\\b`).test(source)) {
      continue;
    }
    warnedHelpers.add(`${file}:${name}`);
    console.warn(
      `[resux] handler "${shown}" uses "${name}", which is not available in a Resux server handler: h3 provides "${name}" but Resux does not, so it is undefined here and the request fails with a ReferenceError and a 500 page. Resux server handlers provide: ${supported}.`
    );
  }
}

function normalizeShownPath(file: string): string {
  return path.relative(process.cwd(), file).split(path.sep).join("/");
}
