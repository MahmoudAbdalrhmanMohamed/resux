/**
 * Real font scanning for the `resuxjs/fonts` module.
 *
 * The module used to hand the configured families to fontless' Vite plugin and stop there. Resux compiles SFC
 * `<style>` blocks and ships app CSS as static files, so that plugin never sees a `font-family` an app declares:
 * a family used only in CSS or a template was never resolved, no files were emitted, and nothing said so. This
 * module walks the app's own CSS and templates, resolves each discovered family through the configured providers,
 * downloads the files once into a cache, and writes them to `public/_resux/fonts` so both the dev server and the
 * build serve them from the app's origin.
 */

import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { ResuxMediaFetchError, fetchResuxGuardedUrl } from "../security/guarded-fetch.js";
import path from "node:path";

/** Where the emitted files live under the app's public directory, and the URL they are served at. */
export const PUBLIC_FONT_BASE = "/_resux/fonts";
const PUBLIC_FONT_SEGMENTS = ["_resux", "fonts"] as const;

/** Bump when the cache entry shape or the generated CSS changes, so old entries are not reused. */
const CACHE_VERSION = 1;

const MAX_FONT_BYTES = 8 * 1024 * 1024;
const MAX_SCANNED_FILE_BYTES = 512 * 1024;
const DOWNLOAD_TIMEOUT_MS = 15_000;

/** Directories Resux apps keep CSS and templates in, relative to the app root. */
const SCAN_DIRECTORIES = ["assets", "app", "components", "layouts", "pages", "public"] as const;
const SCAN_ROOT_FILES = ["app.vue", "error.vue"] as const;
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".resux",
  ".resux-nitro",
  ".nitro",
  ".output",
  ".vercel",
  ".nuxt",
  ".vite",
  "coverage",
  "dist",
]);
const SCANNABLE_EXTENSIONS = new Set([".vue", ".css"]);

/** CSS-wide keywords and generic families: a browser resolves these itself, so there is nothing to fetch. */
const CSS_KEYWORDS = new Set([
  "inherit",
  "initial",
  "revert",
  "revert-layer",
  "unset",
  "auto",
]);
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

/**
 * Families that name a typeface installed with an operating system. They are not on a provider, and a page that
 * asks for one is asking for a system font, so scanning must not try to download them.
 */
const SYSTEM_FAMILIES = new Set([
  "-apple-system",
  "apple color emoji",
  "blinkmacsystemfont",
  "segoe ui",
  "segoe ui variable",
  "segoe ui emoji",
  "segoe ui symbol",
  "calibri",
  "cambria",
  "candara",
  "constantia",
  "corbel",
  "arial",
  "arial black",
  "arial narrow",
  "helvetica",
  "helvetica neue",
  "verdana",
  "tahoma",
  "trebuchet ms",
  "times",
  "times new roman",
  "georgia",
  "garamond",
  "palatino",
  "book antiqua",
  "courier",
  "courier new",
  "liberation mono",
  "liberation sans",
  "liberation serif",
  "consolas",
  "menlo",
  "monaco",
  "lucida console",
  "lucida sans unicode",
  "sf pro text",
  "sf pro display",
  "sf mono",
  "sfmono-regular",
  "new york",
  "iowan old style",
]);

/**
 * A `font-family` value, quoted segments included. It stops at the delimiters a declaration can end with: `;` and `}`
 * in a stylesheet, a newline, and the quote that closes an inline `style="..."` attribute in a template.
 */
const FONT_FAMILY_DECLARATION = /font-family\s*:\s*((?:"[^"]*"|'[^']*'|[^;}{"'<>\n])+)/gi;
const FONT_FACE_BLOCK = /@font-face\s*\{[^}]*\}/gi;
const FONT_FACE_FAMILY = /font-family\s*:\s*([^;}]+)/i;

export interface FontFamilyDeclaration {
  /** The family name as written in the declaration. */
  family: string;
  /** The declaring file, relative to the app root. */
  file: string;
  /** 1-based line of the declaration. */
  line: number;
}

export interface ScannedFontFamily {
  family: string;
  declarations: FontFamilyDeclaration[];
}

export interface FontScanConfig {
  /** Family names the scanner must leave alone, for a font you self-host or never want fetched. */
  ignore?: string[];
  /**
   * What to do when a family the scan discovered cannot be resolved or downloaded. `"warn"` (the default) keeps
   * building: the family is left to a runtime stylesheet link, and the build says which family, where it is used and
   * what the page will do. `"error"` fails the build instead, for a project that would rather stop than serve a page
   * whose font is not the one it names.
   *
   * The default is a warning because the scan reads a family out of CSS the project wrote for other reasons: a
   * provider outage is not a defect in the project, and a build that stops on one cannot be fixed by the person
   * running it. A family the project declares in its own fonts config is the opposite case and is refused, not
   * warned about: that declaration is a demand, and it is not satisfied by a page that falls back to a system font.
   */
  onError?: "error" | "warn";
  /**
   * What to do when a provider that publishes licence text does not have it for a family. `"skip"` (the default)
   * leaves that family out of the output - no font files are written, because files redistributed without their
   * licence are a compliance gap - and keeps building, with a warning that says why and how to self-host it. `"error"`
   * fails the build instead; `"warn"` writes a licence file naming the family, the provider and its terms page and
   * ships the files. Providers that publish no licence text at all always take the warning path.
   */
  onLicenceMissing?: "error" | "warn" | "skip";
  /** Where downloaded files are cached between builds. Defaults to `node_modules/.cache/resux-fonts`. */
  cacheDir?: string;
}

export interface FontResolutionRequest {
  weights: string[];
  styles: string[];
  subsets: string[];
}

export interface ProviderFontSource {
  url: string;
  format?: string;
  init?: RequestInit;
}

export interface ProviderFontFace {
  src: ProviderFontSource[];
  weight?: string | number | [number, number];
  style?: string;
  display?: string;
  unicodeRange?: string[];
  subset?: string;
}

export interface ResolvedFamily {
  provider: string;
  faces: ProviderFontFace[];
}

export type FontFamilyResolver = (
  family: string,
  request: FontResolutionRequest,
) => Promise<ResolvedFamily | null>;

export interface FontFetchResult {
  bytes: Uint8Array;
  /** The URL the bytes came from, after any redirects. A record of provenance has to name this, not the URL asked for. */
  finalUrl: string;
}

/**
 * What a `fetchFont` may hand back. The result object is the shape a new caller should return, because a licence is
 * traced through the URL the bytes actually came from; the bare bytes are accepted so a custom fetcher written before
 * this change keeps working, with the requested URL standing in as its provenance.
 */
export type FontFetcherOutcome =
  | FontFetchResult
  | Uint8Array
  | ArrayBuffer
  | { bytes: Uint8Array | ArrayBuffer; finalUrl?: string };

export type FontFetcher = (url: string, init?: RequestInit) => Promise<FontFetcherOutcome>;

/** A fetcher's answer in one shape, whatever shape the caller returned. */
export function normalizeFontFetch(outcome: FontFetcherOutcome, requestedUrl: string): FontFetchResult {
  if (outcome instanceof Uint8Array) {
    return { bytes: outcome, finalUrl: requestedUrl };
  }
  if (outcome instanceof ArrayBuffer) {
    return { bytes: new Uint8Array(outcome), finalUrl: requestedUrl };
  }
  const bytes = outcome.bytes;
  if (!(bytes instanceof Uint8Array) && !(bytes instanceof ArrayBuffer)) {
    // A fetcher that answers with something else - a Response, a string, nothing - is a mistake in the fetcher, and
    // saying so is better than reading zero bytes off it and reporting the failure somewhere further down.
    throw new TypeError("fetchFont must return a Uint8Array, an ArrayBuffer, or { bytes, finalUrl }");
  }
  return {
    bytes: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
    finalUrl: outcome.finalUrl ?? requestedUrl,
  };
}

/** A fetch that failed with an HTTP status, so a caller can tell "not there" from "could not reach it". */
export class FontFetchError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "FontFetchError";
    this.status = status;
  }
}

export interface EmittedScannedFonts {
  /** `@font-face` rules for every self-hosted family, ready to inline into the page head. */
  css: string;
  /** File names written under `public/_resux/fonts`. */
  files: string[];
  /** Families that were discovered but not self-hosted, in `onError: "warn"` mode only. */
  unresolved: string[];
  /**
   * Families no configured provider has, which the build left to the browser instead of stopping. They get no runtime
   * stylesheet link: asking a provider for a family it does not have is a request that cannot succeed.
   */
  leftToBrowser: string[];
  manifest: FontManifest;
}

export interface FontManifestFamily {
  family: string;
  provider: string;
  weights: string[];
  styles: string[];
  subsets: string[];
  files: string[];
  sources: string[];
  fetchedAt: string;
  /** The licence that ships next to this family's files. */
  licence: {
    kind: string;
    file: string;
    source: string;
    /** False when the provider publishes no licence text and the file only names the terms. */
    textIncluded: boolean;
  };
}

export interface FontManifest {
  generatedBy: string;
  version: string;
  families: FontManifestFamily[];
}

export class ResuxFontScanError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResuxFontScanError";
  }
}

/**
 * A family whose files arrived and whose licence text did not. Its own class because the caller decides what that
 * means: a project that declared the family stops, and a family the scan found is left out of the output rather than
 * shipped without the terms it is redistributed under.
 */
export class ResuxFontLicenceMissingError extends ResuxFontScanError {
  /** What was checked and why it matters, without the paragraph that says what this build did about it. */
  readonly details: string;
  constructor(details: string, outcome: string) {
    super(`${details}\n${outcome}`);
    this.name = "ResuxFontLicenceMissingError";
    this.details = details;
  }
}

/**
 * No configured provider has the family at all. That is not a failure the framework can fix by retrying, or by telling
 * the project to self-host something the provider never had: the browser falls back to a system font for that name,
 * which is what the page did before the scan existed. The build says so and carries on.
 */
export class ResuxFontNotServedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResuxFontNotServedError";
  }
}

/** Replace a block with spaces, so line numbers survive and the block cannot match a declaration pattern. */
function blankOut(value: string): string {
  return value.replace(/[^\n]/g, " ");
}

export function stripFontFaceBlocks(source: string): string {
  return source.replace(FONT_FACE_BLOCK, (block) => blankOut(block));
}

export function stripCssComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, (comment) => blankOut(comment));
}

/** A line lookup for a source string, so a declaration's offset becomes the line a person can open. */
function createLineLookup(source: string): (index: number) => number {
  const newlines: number[] = [];
  for (let index = 0; index < source.length; index++) {
    if (source.charCodeAt(index) === 10) {
      newlines.push(index);
    }
  }
  return (index: number) => {
    let low = 0;
    let high = newlines.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (newlines[middle] < index) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return low + 1;
  };
}

/** Split a `font-family` value on the commas that separate families, leaving `var(...)` intact. */
function splitFamilyList(value: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  for (const character of value) {
    if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth = Math.max(0, depth - 1);
    }
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts;
}

function unquoteFamily(value: string): string {
  return value.trim().replace(/^["']|["']$/g, "").trim();
}

/**
 * The first family in a stack that a provider could serve. A stack is a preference order, so the first name that is
 * not a generic, a system font or a variable reference is the one the author means; the rest are fallbacks. A value
 * that starts with `var()` resolves at runtime and cannot be resolved here.
 */
export function firstResolvableFamily(value: string): string | null {
  for (const candidate of splitFamilyList(value)) {
    const name = unquoteFamily(candidate);
    if (!name) {
      continue;
    }
    const lower = name.toLowerCase();
    if (lower.startsWith("var(") || lower.startsWith("env(")) {
      return null;
    }
    if (CSS_KEYWORDS.has(lower) || GENERIC_FAMILIES.has(lower) || SYSTEM_FAMILIES.has(lower)) {
      continue;
    }
    return name;
  }
  return null;
}

/** The families this source declares `@font-face` rules for: those files are already self-hosted. */
export function declaredFontFaces(source: string): string[] {
  const names: string[] = [];
  for (const block of source.matchAll(FONT_FACE_BLOCK)) {
    const family = FONT_FACE_FAMILY.exec(block[0]);
    if (!family) {
      continue;
    }
    for (const candidate of splitFamilyList(family[1])) {
      const name = unquoteFamily(candidate);
      if (name) {
        names.push(name.toLowerCase());
      }
    }
  }
  return names;
}

export function extractFontFamilyDeclarations(source: string): Array<{ family: string; line: number }> {
  const text = stripCssComments(stripFontFaceBlocks(source));
  const lineOf = createLineLookup(text);
  const declarations: Array<{ family: string; line: number }> = [];
  for (const match of text.matchAll(FONT_FAMILY_DECLARATION)) {
    const family = firstResolvableFamily(match[1] ?? "");
    if (!family) {
      continue;
    }
    declarations.push({ family, line: lineOf(match.index ?? 0) });
  }
  return declarations;
}

type ScanWarning = (message: string) => void;
const printScanWarning: ScanWarning = (message) => console.warn(message);

function warnNotScanned(rootDir: string, file: string, reason: string, warn: ScanWarning): void {
  const relative = path.relative(rootDir, file).split(path.sep).join("/");
  warn(`[resux:fonts] ${relative} was not inspected by the font scan: ${reason}.`);
}

function isMissingScanPath(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}

async function listScannableFiles(rootDir: string, warn: ScanWarning): Promise<string[]> {
  const files: string[] = [];
  const addFile = async (file: string, optional = false): Promise<void> => {
    try {
      const info = await stat(file);
      if (info.size > MAX_SCANNED_FILE_BYTES) {
        warnNotScanned(rootDir, file, `the file is larger than the ${MAX_SCANNED_FILE_BYTES / 1024} KiB scan limit; split it or configure its fonts in resux.config.ts`, warn);
      } else if (info.isFile()) {
        files.push(file);
      } else {
        warnNotScanned(rootDir, file, "the source is not a regular file", warn);
      }
    } catch (error) {
      if (!(optional && isMissingScanPath(error))) {
        warnNotScanned(rootDir, file, "the source's metadata could not be read", warn);
      }
    }
  };
  const visit = async (directory: string, optional = false): Promise<void> => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (!(optional && isMissingScanPath(error))) {
        warnNotScanned(rootDir, directory, "the directory could not be read", warn);
      }
      return;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (entry.isDirectory()) {
        if (SKIPPED_DIRECTORIES.has(entry.name) || entry.name.startsWith(".")) continue;
        await visit(path.join(directory, entry.name));
      } else if (entry.isFile() && SCANNABLE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        await addFile(path.join(directory, entry.name));
      }
    }
  };
  for (const directory of SCAN_DIRECTORIES) await visit(path.join(rootDir, directory), true);
  for (const file of SCAN_ROOT_FILES) await addFile(path.join(rootDir, file), true);
  return files;
}

async function readFontSource(rootDir: string, file: string, warn: ScanWarning): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch {
    warnNotScanned(rootDir, file, "the source could not be read", warn);
    return "";
  }
}

/**
 * Every family the app declares in its own CSS and templates, with the places it is declared, minus the families that
 * need no work: generic and system stacks, families the app already declares `@font-face` rules for, families the
 * project configures itself, and the ones `scan.ignore` names.
 */
const FONT_WEIGHT_DECLARATION = /font-weight\s*:\s*([^;}{"'<>\n]+)/gi;

/** The weight keywords a declaration can carry, mapped to the weight they mean. Relative keywords are not weights. */
const WEIGHT_KEYWORDS: Record<string, string> = { normal: "400", bold: "700" };

/**
 * The weight a declaration asks for, normalized the way the module normalizes a configured weight: a single weight as
 * `"700"`, a range as `"100..900"`. Null for a relative keyword (`lighter`, `bolder`), which names no weight.
 */
export function normalizeDeclaredWeight(value: string): string | null {
  const text = value.trim().toLowerCase();
  if (!text) {
    return null;
  }
  const keyword = WEIGHT_KEYWORDS[text];
  if (keyword) {
    return keyword;
  }
  const range = /^(\d{1,4})(?:\s+(\d{1,4}))?$/.exec(text);
  if (!range) {
    return null;
  }
  const start = Number(range[1]);
  const end = range[2] === undefined ? start : Number(range[2]);
  if (!(start >= 1 && start <= 1000) || !(end >= 1 && end <= 1000)) {
    return null;
  }
  return end === start ? String(start) : `${Math.min(start, end)}..${Math.max(start, end)}`;
}

/** Every weight the source asks for, with the line it asks on. `@font-face` blocks declare a face, they do not use one. */
export function extractFontWeightDeclarations(source: string): Array<{ weight: string; line: number }> {
  const text = stripCssComments(stripFontFaceBlocks(source));
  const lineOf = createLineLookup(text);
  const declarations: Array<{ weight: string; line: number }> = [];
  for (const match of text.matchAll(FONT_WEIGHT_DECLARATION)) {
    const weight = normalizeDeclaredWeight(match[1] ?? "");
    if (!weight) {
      continue;
    }
    declarations.push({ weight, line: lineOf(match.index ?? 0) });
  }
  return declarations;
}

/**
 * The distinct weights the app asks for across its own CSS and templates, sorted. This is what a configured family's
 * weights are checked against: a family that serves a discrete set cannot serve a weight it does not name, and the
 * browser silently snaps the request to the nearest face it does have.
 */
export async function scanDeclaredWeights(rootDir: string, warn: ScanWarning = printScanWarning): Promise<string[]> {
  const weights = new Set<string>();
  for (const file of await listScannableFiles(rootDir, warn)) {
    const source = await readFontSource(rootDir, file, warn);
    if (!source) {
      continue;
    }
    for (const declaration of extractFontWeightDeclarations(source)) {
      weights.add(declaration.weight);
    }
  }
  return [...weights].sort(compareDeclaredWeights);
}

function compareDeclaredWeights(left: string, right: string): number {
  const start = (value: string) => Number(value.split("..")[0]);
  const end = (value: string) => Number(value.split("..")[1] ?? value);
  return start(left) - start(right) || end(left) - end(right) || (left < right ? -1 : left > right ? 1 : 0);
}

export async function scanFontDeclarations(
  rootDir: string,
  options: { ignore?: string[]; configured?: string[]; warn?: ScanWarning } = {},
): Promise<ScannedFontFamily[]> {
  const warn = options.warn ?? printScanWarning;
  const ignored = new Set((options.ignore ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean));
  const configured = new Set((options.configured ?? []).map((name) => name.trim().toLowerCase()).filter(Boolean));
  const provided = new Set<string>();
  const collected: FontFamilyDeclaration[] = [];

  for (const file of await listScannableFiles(rootDir, warn)) {
    const source = await readFontSource(rootDir, file, warn);
    if (!source) {
      continue;
    }
    for (const family of declaredFontFaces(source)) {
      provided.add(family);
    }
    const relative = path.relative(rootDir, file).split(path.sep).join("/");
    for (const declaration of extractFontFamilyDeclarations(source)) {
      collected.push({ family: declaration.family, file: relative, line: declaration.line });
    }
  }

  const byFamily = new Map<string, ScannedFontFamily>();
  for (const declaration of collected) {
    const key = declaration.family.toLowerCase();
    if (provided.has(key) || ignored.has(key) || configured.has(key)) {
      continue;
    }
    const existing = byFamily.get(key);
    if (existing) {
      if (existing.declarations.length < 4) {
        existing.declarations.push(declaration);
      }
      continue;
    }
    byFamily.set(key, { family: declaration.family, declarations: [declaration] });
  }

  return [...byFamily.values()].sort((left, right) => left.family.localeCompare(right.family));
}

function describeDeclarations(declarations: FontFamilyDeclaration[]): string {
  const places = declarations.map((declaration) => `${declaration.file}:${declaration.line}`);
  const shown = places.slice(0, 3).join(", ");
  return places.length > 3 ? `${shown} and ${places.length - 3} more` : shown;
}

/**
 * A resolver backed by unifont's providers. Only providers the project enables are consulted, so a project that turns
 * Google off does not silently reach Google.
 */
export async function createProviderResolver(
  providers: Record<string, unknown> | undefined,
): Promise<{ resolve: FontFamilyResolver; fingerprint: string }> {
  const configured = providers ?? {};
  const enabled = (name: string, fallback: boolean): boolean => {
    const value = configured[name];
    return value === undefined ? fallback : value !== false;
  };
  const optionsOf = (name: string): Record<string, unknown> | undefined => {
    const value = configured[name];
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
  };

  const names = ["google", "bunny", "fontshare", "fontsource"].filter((name) => enabled(name, name === "google"));
  const fingerprint = names.join(",") || "none";
  if (names.length === 0) {
    return { resolve: async () => null, fingerprint };
  }

  const { createUnifont, providers: unifontProviders } = await import("unifont");
  const instances = names.map((name) => {
    const factory = (unifontProviders as Record<string, (options?: unknown) => unknown>)[name];
    return factory(optionsOf(name));
  });
  const unifont = await createUnifont(instances as never);

  const resolve: FontFamilyResolver = async (family, request) => {
    const result = await unifont.resolveFont(family, {
      weights: request.weights,
      styles: request.styles as never,
      subsets: request.subsets,
      formats: ["woff2"],
    });
    if (!result?.fonts?.length) {
      return null;
    }
    return {
      provider: result.provider ?? names[0],
      faces: result.fonts.map((font) => ({
        src: font.src
          .filter((source): source is { url: string; format?: string } => "url" in source)
          .map((source) => ({ url: source.url, format: source.format, init: font.meta?.init })),
        weight: font.weight,
        style: font.style,
        display: font.display,
        unicodeRange: font.unicodeRange,
        subset: font.meta?.subset,
      })),
    };
  };

  return { resolve, fingerprint };
}

/**
 * The font downloader: HTTPS on every hop, a redirect out of HTTPS refused rather than followed, every address validated
 * before it is fetched and pinned to what was validated, the body capped, the whole thing bounded by a timeout.
 *
 * It used to check the scheme of the URL it was handed and then follow whatever that URL redirected to - to a loopback
 * port, to a link-local address, to anything - and write the body into the app's public directory under a font name. The
 * guard is the same one the media endpoints fetch through; only the policy differs.
 */
/** The policy the font downloader fetches under: HTTPS on every hop, the font size cap, the download timeout. */
export const RESUX_FONT_FETCH_POLICY = {
  protocols: ["https:"],
  maxBytes: MAX_FONT_BYTES,
  timeoutMs: DOWNLOAD_TIMEOUT_MS,
  noun: "Font",
} as const;

export const defaultFontFetcher: FontFetcher = async (url) => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new FontFetchError(`"${url}" is not a valid URL`, 0);
  }
  let result;
  try {
    result = await fetchResuxGuardedUrl(parsed, {
      ...RESUX_FONT_FETCH_POLICY,
      protocols: [...RESUX_FONT_FETCH_POLICY.protocols],
      messages: {
        protocol: () => `refusing to download a font over ${parsed.protocol} (only https is allowed)`,
        network: (detail) => (detail ? `Failed to download the font: ${detail}` : "Failed to download the font."),
      },
    });
  } catch (error) {
    if (error instanceof ResuxMediaFetchError) {
      throw new FontFetchError(error.message, error.statusCode);
    }
    throw error;
  }
  if (!result.response.ok) {
    throw new FontFetchError(`${parsed.host} responded ${result.response.status}`, result.response.status);
  }
  return { bytes: new Uint8Array(result.body ?? new ArrayBuffer(0)), finalUrl: result.finalUrl.href };
};

/**
 * Where a provider publishes the licence text for a family. Google Fonts keeps one directory per family in the
 * google/fonts repository, under the licence it is released with, and the file starts with the family's copyright
 * line: that text is what has to travel with the files we redistribute.
 */
const LICENCE_SOURCES: Record<string, (family: string) => string[]> = {
  google: (family) => {
    const slug = family.toLowerCase().replace(/[^a-z0-9]+/g, "");
    return [
      `https://raw.githubusercontent.com/google/fonts/main/ofl/${slug}/OFL.txt`,
      `https://raw.githubusercontent.com/google/fonts/main/apache/${slug}/LICENSE.txt`,
      `https://raw.githubusercontent.com/google/fonts/main/ufl/${slug}/UFL.txt`,
      `https://raw.githubusercontent.com/google/fonts/main/ofl/${slug}/LICENSE.txt`,
    ];
  },
};

/** Where a provider without a licence text endpoint states its terms. */
const LICENCE_URLS: Record<string, string> = {
  google: "https://fonts.google.com/attribution",
  bunny: "https://fonts.bunny.net",
  fontshare: "https://www.fontshare.com/licenses",
  fontsource: "https://fontsource.org",
  npm: "https://www.npmjs.com",
};

function licenceKind(text: string): string {
  if (/SIL Open Font License/i.test(text)) return "OFL-1.1";
  if (/Apache License/i.test(text)) return "Apache-2.0";
  if (/Ubuntu Font Licen[cs]e/i.test(text)) return "UFL-1.0";
  return "see licence file";
}

interface FamilyLicence {
  /** The file written next to the fonts, named after the family. */
  name: string;
  text: string;
  kind: string;
  /** The URL the text came from, or the provider's licence page when the provider publishes no text. */
  source: string;
  /** False when the provider publishes no licence text this build could read. */
  textFound: boolean;
}

/**
 * The licence that has to accompany a family's files. A provider that publishes the text gets it fetched, so the
 * licence itself travels with the fonts; a provider that does not gets a file naming the family, the provider and the
 * terms, which is recorded as such rather than passed off as the licence.
 */
async function resolveFamilyLicence(
  provider: string,
  family: string,
  fetchFont: FontFetcher,
  warn: (message: string) => void,
  options: { onLicenceMissing?: "error" | "warn" | "skip"; where: string },
): Promise<FamilyLicence> {
  const name = `${slugifyFamily(family)}-LICENSE.txt`;
  const sources = LICENCE_SOURCES[provider]?.(family) ?? [];
  for (const url of sources) {
    try {
      const fetched = normalizeFontFetch(await fetchFont(url), url);
      const text = new TextDecoder().decode(fetched.bytes).trim();
      if (!text) {
        continue;
      }
      // The record names the URL the text actually came from, not the one that was asked for.
      return { name, text: `${text}\n`, kind: licenceKind(text), source: fetched.finalUrl, textFound: true };
    } catch (error) {
      if (error instanceof FontFetchError && error.status === 404) {
        continue;
      }
      throw error;
    }
  }

  const page = LICENCE_URLS[provider] ?? "the provider's site";
  if (sources.length > 0 && options.onLicenceMissing !== "warn") {
    const details = [
      `[resux:fonts] Cannot find the licence text for the font family "${family}" from ${provider}, used in ${options.where}.`,
      `The ${provider} provider publishes a licence for every family it serves, so the files for "${family}" cannot be written without it.`,
      `Checked ${sources.length} path${sources.length === 1 ? "" : "s"}, all missing:`,
      ...sources.map((url) => `  ${url}`),
      "A miss here usually means the family's directory in the provider's repository is named differently from the name this build derives from the family name.",
    ].join("\n");
    throw new ResuxFontLicenceMissingError(details, [
      "The build stopped rather than ship the font files without the licence they are redistributed under. Do one of these:",
      `  - self-host it: add { name: "${family}", provider: "local", src: "/fonts/your-file.woff2" } to the fonts families in resux.config.ts, with its licence file next to it`,
      `  - ship without the text: set scan.onLicenceMissing: "warn" in the resuxjs/fonts module options in resux.config.ts to write a licence file naming the source instead`,
      `  - leave the family alone: add "${family}" to fonts.scan.ignore in resux.config.ts (the resuxjs/fonts module option scan.ignore)`,
    ].join("\n"));
  }
  warn(
    `[resux:fonts] No licence text found for "${family}" from ${provider}`
    + (sources.length > 0 ? ` (checked ${sources.length} path${sources.length === 1 ? "" : "s"} under google/fonts)` : "")
    + `. Wrote ${name} naming the family, the provider and ${page} instead. Add the licence text yourself if you redistribute these files.`,
  );
  return {
    name,
    text: [
      `${family} (${provider})`,
      "",
      `Licence: ${page}`,
      "",
      "This build could not read the licence text from the provider, so this file records the family, the",
      "provider and where its terms are published. Keep the provider's terms when you redistribute these files.",
      "",
    ].join("\n"),
    kind: "see licence file",
    source: page,
    textFound: false,
  };
}

function slugifyFamily(family: string): string {
  return family.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "font";
}

/**
 * The cache key covers everything that changes the emitted files: the cache format version, the providers consulted,
 * the family, and the weights, styles and subsets requested.
 */
export function fontCacheKey(parts: {
  fingerprint: string;
  family: string;
  request: FontResolutionRequest;
}): string {
  return createHash("sha256")
    .update(JSON.stringify([
      CACHE_VERSION,
      parts.fingerprint,
      parts.family.toLowerCase(),
      parts.request.weights,
      parts.request.styles,
      parts.request.subsets,
    ]))
    .digest("hex")
    .slice(0, 24);
}

interface FontCacheEntry {
  family: string;
  provider: string;
  fingerprint: string;
  request: FontResolutionRequest;
  fetchedAt: string;
  sourceUrls: string[];
  files: Array<{ name: string; bytes: number; sha256: string }>;
  css: string;
  licence: FamilyLicence;
}

async function readCacheEntry(directory: string): Promise<FontCacheEntry | null> {
  const file = path.join(directory, "entry.json");
  const raw = await readFile(file, "utf8").catch(() => null);
  if (!raw) {
    return null;
  }
  let entry: FontCacheEntry;
  try {
    entry = JSON.parse(raw) as FontCacheEntry;
  } catch {
    return null;
  }
  if (!entry || !Array.isArray(entry.files) || typeof entry.css !== "string") {
    return null;
  }
  // An entry written before licences travelled with the files is refetched rather than shipped without one.
  if (!entry.licence || typeof entry.licence.text !== "string" || !entry.licence.name) {
    return null;
  }
  for (const file of entry.files) {
    const present = await stat(path.join(directory, file.name)).then((info) => info.size === file.bytes).catch(() => false);
    if (!present) {
      return null;
    }
  }
  return entry;
}

function formatCssWeight(weight: ProviderFontFace["weight"]): string | null {
  if (typeof weight === "number") {
    return String(weight);
  }
  if (typeof weight === "string" && weight.trim()) {
    return weight.trim();
  }
  if (Array.isArray(weight) && weight.length === 2) {
    return `${weight[0]} ${weight[1]}`;
  }
  return null;
}

function buildFaceCss(
  family: string,
  face: ProviderFontFace,
  fileUrl: string,
  format: string | undefined,
): string {
  const declarations = [`font-family: "${family.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`];
  if (face.style) {
    declarations.push(`font-style: ${face.style}`);
  }
  const weight = formatCssWeight(face.weight);
  if (weight) {
    declarations.push(`font-weight: ${weight}`);
  }
  declarations.push(`font-display: ${face.display ?? "swap"}`);
  declarations.push(`src: url("${fileUrl}")${format ? ` format("${format}")` : ""}`);
  if (face.unicodeRange?.length) {
    declarations.push(`unicode-range: ${face.unicodeRange.join(", ")}`);
  }
  return `@font-face { ${declarations.join("; ")}; }`;
}

function preferredSource(face: ProviderFontFace): ProviderFontSource | null {
  const woff2 = face.src.find((source) => source.format === "woff2" || /\.woff2(?:[?#]|$)/i.test(source.url));
  return woff2 ?? face.src[0] ?? null;
}

export interface EmitScannedFontsOptions {
  rootDir: string;
  families: ScannedFontFamily[];
  resolve: FontFamilyResolver;
  fingerprint: string;
  version: string;
  request: FontResolutionRequest;
  cacheDir?: string;
  onError?: "error" | "warn";
  onLicenceMissing?: "error" | "warn" | "skip";
  fetchFont?: FontFetcher;
  warn?: (message: string) => void;
  log?: (message: string) => void;
}

function leftToBrowserMessage(scanned: ScannedFontFamily, reason: string): string {
  const places = describeDeclarations(scanned.declarations);
  return [
    `[resux:fonts] Left the font family "${scanned.family}" to the browser: it is used in ${places}, and it cannot be self-hosted.`,
    reason,
    "The page falls back to a system font for that name. A misspelled family name falls back the same way instead of being self-hosted, so check the spelling if you meant a family the provider has.",
    "To self-host it, add it to the fonts families in resux.config.ts:",
    `  { name: "${scanned.family}", provider: "local", src: "/fonts/your-file.woff2" }`,
    `To say nothing about it, add "${scanned.family}" to fonts.scan.ignore in resux.config.ts (the resuxjs/fonts module option scan.ignore).`,
  ].join("\n");
}

function licenceLeftOutMessage(scanned: ScannedFontFamily, details: string): string {
  return [
    details,
    `The build continued without "${scanned.family}": its files are not written, because the scan does not ship a font it has no licence to redistribute.`,
    "The page requests that family from the provider at runtime instead, as it would without the scan.",
    `To self-host it anyway: add { name: "${scanned.family}", provider: "local", src: "/fonts/your-file.woff2" } with its licence file next to it, or set scan.onLicenceMissing: "warn" to ship the files with a licence file that names the source.`,
  ].join("\n");
}

function unresolvedMessage(
  scanned: ScannedFontFamily,
  reason: string,
  details: string,
): string {
  const places = describeDeclarations(scanned.declarations);
  return [
    `[resux:fonts] Cannot self-host the font family "${scanned.family}" used in ${places}.`,
    reason,
    "The build continues and the page requests that family from the provider at runtime, so it renders in whatever the browser falls back to until that request answers.",
    "Do one of these:",
    `  - self-host it: add { name: "${scanned.family}", provider: "local", src: "/fonts/your-file.woff2" } to the fonts families in resux.config.ts`,
    `  - leave it to a fallback: add "${scanned.family}" to fonts.scan.ignore in resux.config.ts (the resuxjs/fonts module option scan.ignore)`,
    "  - stop scanning: set autoScan: false in the resuxjs/fonts module options in resux.config.ts",
    "To stop the build on a family the scan cannot self-host instead, set scan.onError: \"error\" in the resuxjs/fonts module options in resux.config.ts.",
    details,
  ].filter(Boolean).join("\n");
}

/**
 * Resolve, download and emit the discovered families. Files are cached by family and request, so a rebuild reads the
 * cache instead of the network; the cache is the only thing that makes an offline rebuild work.
 */
export async function emitScannedFonts(options: EmitScannedFontsOptions): Promise<EmittedScannedFonts> {
  const {
    rootDir,
    families,
    resolve,
    fingerprint,
    version,
    request,
    onError = "warn",
    onLicenceMissing = "skip",
    fetchFont = defaultFontFetcher,
    warn = (message: string) => console.warn(message),
    log = () => {},
  } = options;
  const cacheRoot = options.cacheDir
    ?? path.join(rootDir, "node_modules", ".cache", "resux-fonts");
  const publicDirectory = path.join(rootDir, "public", ...PUBLIC_FONT_SEGMENTS);

  const emitted: Array<{ family: FontManifestFamily; css: string }> = [];
  const unresolved: string[] = [];
  const leftToBrowser: string[] = [];
  const failures: string[] = [];

  for (const scanned of families) {
    const key = fontCacheKey({ fingerprint, family: scanned.family, request });
    const cacheDirectory = path.join(cacheRoot, key);
    let entry = await readCacheEntry(cacheDirectory);
    const fromCache = Boolean(entry);

    if (!entry) {
      try {
        entry = await downloadFamily({
          scanned,
          request,
          resolve,
          fetchFont,
          fingerprint,
          cacheDirectory,
          warn,
          onLicenceMissing,
        });
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        if (error instanceof ResuxFontNotServedError) {
          // Not a build failure: no provider has the family, so nothing could ever be self-hosted for it. The scan
          // says which family, where it is used and how to silence it, then leaves the name to the browser.
          warn(leftToBrowserMessage(scanned, reason));
          leftToBrowser.push(scanned.family);
          continue;
        }
        if (error instanceof ResuxFontLicenceMissingError) {
          // The bytes arrived and the terms did not. Shipping a font without the licence it is redistributed under is
          // the one thing this scan must not do quietly, and stopping a build over a provider's missing text is not
          // something the person running it can fix. The default leaves the family out and says so; "error" is the
          // project asking for the stop, and "warn" never reaches here (it writes the naming licence file instead).
          if (onLicenceMissing === "error") {
            failures.push(error.message);
            continue;
          }
          warn(licenceLeftOutMessage(scanned, error.details));
          unresolved.push(scanned.family);
          continue;
        }
        if (onError === "warn") {
          warn(error instanceof ResuxFontScanError ? error.message : unresolvedMessage(scanned, reason, ""));
          unresolved.push(scanned.family);
          continue;
        }
        if (error instanceof ResuxFontScanError) {
          // A licence miss already explains itself, names the paths it tried and the ways out; wrapping it in the
          // font failure message would bury it under a second set of fixes that do not apply.
          failures.push(error.message);
          continue;
        }
        failures.push(unresolvedMessage(scanned, reason, ""));
        continue;
      }
    }

    await mkdir(publicDirectory, { recursive: true });
    for (const file of entry.files) {
      const target = path.join(publicDirectory, file.name);
      const present = await stat(target).then((info) => info.size === file.bytes).catch(() => false);
      if (!present) {
        await copyFile(path.join(cacheDirectory, file.name), target);
      }
    }

    await writeFile(path.join(publicDirectory, entry.licence.name), entry.licence.text, "utf8");

    emitted.push({
      css: entry.css,
      family: {
        family: entry.family,
        provider: entry.provider,
        weights: request.weights,
        styles: request.styles,
        subsets: request.subsets,
        files: entry.files.map((file) => file.name),
        sources: entry.sourceUrls,
        fetchedAt: entry.fetchedAt,
        licence: {
          kind: entry.licence.kind,
          file: entry.licence.name,
          source: entry.licence.source,
          textIncluded: entry.licence.textFound,
        },
      },
    });
    log(`[resux:fonts] self-hosted "${scanned.family}" (${entry.files.length} file${entry.files.length === 1 ? "" : "s"}, ${entry.provider}${fromCache ? ", from cache" : ""})`);
  }

  if (failures.length > 0) {
    throw new ResuxFontScanError(failures.join("\n\n"));
  }

  if (leftToBrowser.length > 0) {
    // One line in the build summary, so a family the build walked past is not only in a warning further up the log.
    const names = leftToBrowser.map((family) => `"${family}"`).join(", ");
    log(`[resux:fonts] left ${leftToBrowser.length === 1 ? "a family" : `${leftToBrowser.length} families`} to the browser: ${names}`);
  }

  const manifest: FontManifest = {
    generatedBy: "resuxjs/fonts",
    version,
    families: emitted.map((entry) => entry.family),
  };

  if (emitted.length > 0) {
    await writeManifest(publicDirectory, manifest);
  }

  return {
    css: emitted.map((entry) => entry.css).filter(Boolean).join("\n"),
    files: manifest.families.flatMap((family) => family.files),
    unresolved,
    leftToBrowser,
    manifest,
  };
}

async function downloadFamily(options: {
  scanned: ScannedFontFamily;
  request: FontResolutionRequest;
  resolve: FontFamilyResolver;
  fetchFont: FontFetcher;
  fingerprint: string;
  cacheDirectory: string;
  warn: (message: string) => void;
  onLicenceMissing?: "error" | "warn" | "skip";
}): Promise<FontCacheEntry> {
  const { scanned, request, resolve, fetchFont, fingerprint, cacheDirectory, warn } = options;
  const resolved = await resolve(scanned.family, request);
  if (!resolved || resolved.faces.length === 0) {
    throw new ResuxFontNotServedError(
      `No configured font provider has a family named "${scanned.family}" (providers: ${fingerprint}).`,
    );
  }

  const downloaded = new Map<string, { name: string; bytes: number; sha256: string; bytesData: Uint8Array; format?: string }>();
  const rules: string[] = [];
  const sourceUrls: string[] = [];

  for (const face of resolved.faces) {
    const source = preferredSource(face);
    if (!source) {
      continue;
    }
    let file = downloaded.get(source.url);
    if (!file) {
      const fetched = normalizeFontFetch(await fetchFont(source.url, source.init), source.url);
      const bytesData = fetched.bytes;
      sourceUrls.push(fetched.finalUrl);
      const sha256 = createHash("sha256").update(bytesData).digest("hex");
      const extension = source.format === "woff2" || /\.woff2(?:[?#]|$)/i.test(source.url) ? "woff2" : "woff";
      file = {
        name: `${slugifyFamily(scanned.family)}-${sha256.slice(0, 10)}.${extension}`,
        bytes: bytesData.byteLength,
        sha256,
        bytesData,
        format: source.format,
      };
      downloaded.set(source.url, file);
    }
    rules.push(buildFaceCss(scanned.family, face, `${PUBLIC_FONT_BASE}/${file.name}`, file.format));
  }

  if (downloaded.size === 0) {
    throw new Error(`The provider resolved "${scanned.family}" but returned no downloadable font file.`);
  }

  await mkdir(cacheDirectory, { recursive: true });
  const files: FontCacheEntry["files"] = [];
  for (const file of downloaded.values()) {
    await writeFile(path.join(cacheDirectory, file.name), file.bytesData);
    files.push({ name: file.name, bytes: file.bytes, sha256: file.sha256 });
  }

  const licence = await resolveFamilyLicence(resolved.provider, scanned.family, fetchFont, warn, {
    onLicenceMissing: options.onLicenceMissing,
    where: describeDeclarations(scanned.declarations),
  });

  const entry: FontCacheEntry = {
    family: scanned.family,
    provider: resolved.provider,
    fingerprint,
    request,
    fetchedAt: new Date().toISOString(),
    sourceUrls: [...new Set(sourceUrls)],
    files,
    css: rules.join("\n"),
    licence,
  };
  await writeFile(path.join(cacheDirectory, "entry.json"), `${JSON.stringify(entry, null, 2)}\n`, "utf8");
  return entry;
}

async function writeManifest(publicDirectory: string, manifest: FontManifest): Promise<void> {
  await mkdir(publicDirectory, { recursive: true });
  const referenced = new Set(manifest.families.flatMap((family) => family.files));
  const licences = new Set(manifest.families.map((family) => family.licence.file));
  const existing = await readdir(publicDirectory).catch(() => [] as string[]);
  for (const file of existing) {
    const staleFont = file.endsWith(".woff2") && !referenced.has(file);
    const staleLicence = file.endsWith("-LICENSE.txt") && !licences.has(file);
    if (staleFont || staleLicence) {
      await rm(path.join(publicDirectory, file), { force: true });
    }
  }
  await writeFile(
    path.join(publicDirectory, "fonts.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
}

/** The weights a scanned family is downloaded at: the project's `defaults.weights`, or a variable range. */
export function scannedFontRequest(
  defaults: { weights?: unknown[]; styles?: unknown[]; subsets?: unknown[] } | undefined,
  normalizeWeight: (value: unknown) => string | null,
): FontResolutionRequest {
  const weights = (defaults?.weights ?? [])
    .map((weight) => normalizeWeight(weight))
    .filter((weight): weight is string => Boolean(weight));
  const styles = (defaults?.styles ?? [])
    .map((style) => String(style).trim().toLowerCase())
    .filter((style) => style === "normal" || style === "italic" || style === "oblique");
  const subsets = (defaults?.subsets ?? [])
    .map((subset) => String(subset).trim().toLowerCase())
    .filter(Boolean);
  return {
    weights: weights.length > 0
      ? [...new Set(weights)].sort((a, b) => a.localeCompare(b, "en", { numeric: true }))
      : ["100 900"],
    styles: styles.length > 0 ? [...new Set(styles)] : ["normal"],
    subsets: subsets.length > 0 ? [...new Set(subsets)] : ["latin"],
  };
}
