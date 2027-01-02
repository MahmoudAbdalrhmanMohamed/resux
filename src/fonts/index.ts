import { compareCodeUnits } from "../core/text.js";
import { assertOneOf, readOneOf } from "../core/config.js";
import { defineResuxModule } from "../kit/index.js";
import {
  createProviderResolver,
  emitScannedFonts,
  normalizeDeclaredWeight,
  scanDeclaredWeights,
  scanFontDeclarations,
  scannedFontRequest,
  ResuxFontScanError,
  type FontScanConfig,
} from "./scan.js";
import {
  classifyDeclaredGoogleFamilies,
  googleFamilySegment,
  probeGoogleStylesheet,
  probeVariableWeightRange,
} from "./variable-range.js";

// fontaine and fontless are build-time libraries. Static imports made every
// runtime import of this entry (for example `googleFont` in a page) require them
// to be installed and packaged, which serverless targets that ship the published
// package as-is (Vercel) do not guarantee. Load them only when the build-time
// code paths actually run.
type FontaineModule = typeof import("fontaine");
type FontlessModule = typeof import("fontless");
type FontFamilyMetrics = Awaited<ReturnType<FontaineModule["getMetricsForFamily"]>>;

let fontaineModulePromise: Promise<FontaineModule> | null = null;
let fontlessModulePromise: Promise<FontlessModule> | null = null;

function loadFontaine(): Promise<FontaineModule> {
  fontaineModulePromise ??= import("fontaine");
  return fontaineModulePromise;
}

function loadFontless(): Promise<FontlessModule> {
  fontlessModulePromise ??= import("fontless");
  return fontlessModulePromise;
}

/**
 * The accepted strategies. The type derives from the list, so the check and the type cannot drift apart.
 * @internal
 */
export const RESUX_FONT_STRATEGIES = ["eager", "preload", "lazy"] as const;
export type ResuxFontStrategy = (typeof RESUX_FONT_STRATEGIES)[number];
/**
 * The one home of the default loading strategy. It is read twice - once as the module default that a project
 * inherits and once as the fallback in the family reader - and when those two literals were written separately a
 * change to the module default moved nothing, because the reader still answered the old value.
 * @internal
 */
export const DEFAULT_FONT_STRATEGY: ResuxFontStrategy = "preload";
/**
 * The accepted display values. The type derives from the list, so the check and the type cannot drift apart.
 * @internal
 */
export const RESUX_FONT_DISPLAYS = ["auto", "block", "swap", "fallback", "optional"] as const;
export type ResuxFontDisplay = (typeof RESUX_FONT_DISPLAYS)[number];
/**
 * The providers `fonts.providers` accepts as keys. This is a wider set than `ResuxFontProvider`: the module forwards
 * each key to fontless, which serves providers a family can also be resolved from without naming one.
 * @internal
 */
export const RESUX_FONT_PROVIDER_KEYS = ["google", "bunny", "fontshare", "fontsource", "local"] as const;
export type ResuxFontProviderKey = (typeof RESUX_FONT_PROVIDER_KEYS)[number];
/**
 * The accepted providers. The type derives from the list, so the check and the type cannot drift apart.
 * @internal
 */
export const RESUX_FONT_PROVIDERS = ["google", "local", "remote"] as const;
export type ResuxFontProvider = (typeof RESUX_FONT_PROVIDERS)[number];

export type ResuxFontWeightName =
  | "thin"
  | "hairline"
  | "extralight"
  | "extra-light"
  | "ultralight"
  | "light"
  | "normal"
  | "regular"
  | "medium"
  | "semibold"
  | "semi-bold"
  | "demibold"
  | "bold"
  | "extrabold"
  | "extra-bold"
  | "ultrabold"
  | "black"
  | "heavy";

export type ResuxFontWeight = number | ResuxFontWeightName | (string & {});

export interface ResuxFontSourceInput {
  url: string;
  format?: "woff2" | "woff" | "truetype" | "opentype" | "embedded-opentype";
}

export interface ResuxFontFaceInput {
  src: string | ResuxFontSourceInput | Array<string | ResuxFontSourceInput>;
  weight?: ResuxFontWeight;
  style?: "normal" | "italic" | "oblique";
  display?: ResuxFontDisplay;
  unicodeRange?: string;
  preload?: boolean;
  axes?: Record<string, number | [number, number]>;
}

export interface ResuxFontFamilyInput {
  name: string;
  provider?: ResuxFontProvider;
  weights?: ResuxFontWeight[];
  display?: ResuxFontDisplay;
  strategy?: ResuxFontStrategy;
  deferUntilPageLoad?: boolean;
  src?: string | ResuxFontSourceInput | Array<string | ResuxFontSourceInput>;
  faces?: ResuxFontFaceInput[];
  weight?: ResuxFontWeight;
  style?: "normal" | "italic" | "oblique";
  unicodeRange?: string;
  preload?: boolean;
  variable?: string;
  axes?: Record<string, number | [number, number]>;
  fallbacks?: string[];
}


export interface ResuxFontsModuleOptions {
  /**
   * Scan the app's CSS and templates for `font-family` declarations and self-host what they use. Defaults to true.
   * A discovered family is resolved through the configured providers, downloaded once, and served from
   * `public/_resux/fonts`; a family that cannot be fetched leaves the build running and is served from the provider at
   * runtime instead, with a warning that names it, unless `scan.onError: "error"` asks for the build to stop.
   *
   * The two cases are deliberately different. A family declared in `families` below is a demand: the build stops when
   * the provider cannot produce it, because a page that quietly falls back to a system font is not the page the
   * project asked for. A family the scan read out of CSS is a discovery: a provider outage is not a defect in the
   * project, and the page keeps the runtime link it had before the scan existed.
   */
  autoScan?: boolean;

  /** How scanning treats a discovered family: which to leave alone, where to cache, and whether a failure stops the build. */
  scan?: FontScanConfig;

  /** Global font defaults across all resolved families */
  defaults?: {
    preload?: boolean;
    subsets?: string[];
    weights?: ResuxFontWeight[];
    styles?: Array<"normal" | "italic" | "oblique">;
    fallbacks?: string[];
  };

  /** Provider configurations, keyed by the providers this module forwards to fontless. */
  providers?: Partial<Record<ResuxFontProviderKey, boolean | Record<string, unknown>>>;

  /** Devtools panel toggle during development (defaults to true) */
  devtools?: boolean;

  /** Backward-compatible Google Fonts declaration. */
  google?: ResuxFontFamilyInput[];
  /** Provider-aware families. Local/remote families can provide src/faces; Google families use weights. */
  families?: ResuxFontFamilyInput[];
  preconnect?: boolean;
  strategy?: ResuxFontStrategy;
  deferUntilPageLoad?: boolean;
}

const VALID_STYLES = new Set(["normal", "italic", "oblique"]);
const VALID_FORMATS = new Set(["woff2", "woff", "truetype", "opentype", "embedded-opentype"]);

function normalizeFamily(input: ResuxFontFamilyInput, resolvedQuery?: string): string | null {
  const name = sanitizeFontFamilyName(input.name);
  if (!name) {
    return null;
  }
  const encodedName = googleFamilySegment(name);
  if (resolvedQuery) {
    return resolvedQuery;
  }
  const weights = Array.isArray(input.weights)
    ? input.weights
      .map(normalizeWeight)
      .filter((weight): weight is string => Boolean(weight))
    : [];
  if (!weights.length) {
    return encodedName;
  }
  const normalizedWeights = [...new Set(weights)].sort(compareNormalizedWeights);
  return `${encodedName}:wght@${normalizedWeights.join(";")}`;
}

function sanitizeFontFamilyName(value: unknown): string {
  return String(value || "").trim().replace(/[\u0000-\u001f\u007f]/g, "");
}

const NAMED_WEIGHTS: Record<string, string> = {
  thin: "100",
  hairline: "100",
  extralight: "200",
  "extra-light": "200",
  ultralight: "200",
  light: "300",
  normal: "400",
  regular: "400",
  medium: "500",
  semibold: "600",
  "semi-bold": "600",
  demibold: "600",
  bold: "700",
  extrabold: "800",
  "extra-bold": "800",
  ultrabold: "800",
  black: "900",
  heavy: "900",
};

function normalizeWeight(value: number | string): string | null {
  const normalized = String(value).trim().toLowerCase();
  if (Object.hasOwn(NAMED_WEIGHTS, normalized)) return NAMED_WEIGHTS[normalized];
  const match = /^(\d{1,4})(?:\.\.(\d{1,4}))?$/.exec(normalized);
  if (!match) {
    return null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : undefined;
  if (start < 1 || start > 1000 || (end !== undefined && (end < start || end > 1000))) {
    return null;
  }
  return end === undefined ? String(start) : `${start}..${end}`;
}

function normalizeCssWeight(value: number | string | undefined): string {
  const normalized = value === undefined ? null : normalizeWeight(value);
  if (!normalized) return "400";
  return normalized.replace("..", " ");
}

function compareNormalizedWeights(left: string, right: string): number {
  const leftRange = readWeightRange(left);
  const rightRange = readWeightRange(right);
  return leftRange.start - rightRange.start
    || leftRange.end - rightRange.end
    || compareCodeUnits(left, right);
}

function readWeightRange(value: string): { start: number; end: number } {
  const separator = value.indexOf("..");
  const start = Number(separator < 0 ? value : value.slice(0, separator));
  const end = separator < 0 ? start : Number(value.slice(separator + 2));
  return { start, end };
}

function normalizeDisplay(value: unknown): ResuxFontDisplay {
  return readOneOf(value, RESUX_FONT_DISPLAYS, "fonts.families[].display", "swap");
}

function normalizeStyle(value: unknown): "normal" | "italic" | "oblique" {
  return typeof value === "string" && VALID_STYLES.has(value)
    ? value as "normal" | "italic" | "oblique"
    : "normal";
}

function buildGoogleFontsHref(families: string[], display: unknown): string {
  const familyQuery = families.map((family) => `family=${family}`).join("&");
  return `https://fonts.googleapis.com/css2?${familyQuery}&display=${normalizeDisplay(display)}`;
}

export function googleFont(input: ResuxFontFamilyInput): ResuxFontFamilyInput {
  return { ...input, provider: "google" };
}

export function localFont(input: ResuxFontFamilyInput): ResuxFontFamilyInput {
  return { ...input, provider: "local" };
}

function resolveFamilyStrategy(
  input: ResuxFontFamilyInput,
  options: ResuxFontsModuleOptions,
): ResuxFontStrategy {
  // Both spellings are read through the reader, so a strategy the module cannot act on stops the build instead of
  // being passed through: an unknown one was handed to the grouping that keys families by strategy and disappeared.
  const declared = readOneOf(input.strategy, RESUX_FONT_STRATEGIES, `fonts.families["${input.name}"].strategy`, DEFAULT_FONT_STRATEGY);
  const moduleDefault = readOneOf(options.strategy, RESUX_FONT_STRATEGIES, "fonts.strategy", DEFAULT_FONT_STRATEGY);
  if (input.deferUntilPageLoad === true) {
    return "lazy";
  }
  if (input.deferUntilPageLoad === false) {
    if (input.strategy) {
      return declared;
    }
    return moduleDefault === "lazy" ? "eager" : moduleDefault;
  }
  if (input.strategy) {
    if (options.deferUntilPageLoad === true) {
      warnAboutModuleDeferIgnored(input, declared);
    }
    return declared;
  }
  if (options.deferUntilPageLoad === true) {
    return "lazy";
  }
  return moduleDefault;
}

const warnedStrategyConflicts = new Set<string>();

const warnedModuleDeferIgnored = new Set<string>();

/**
 * Warns when a family's own `strategy` beats the module-level `fonts.deferUntilPageLoad`.
 *
 * The same question the family-level conflict asks, one level up: a project that sets `deferUntilPageLoad: true` for
 * every family and a `strategy` on one of them gets the family's strategy and nothing said so. The family still wins -
 * the more specific declaration is the right one - it just has to say it.
 */
function warnAboutModuleDeferIgnored(
  input: ResuxFontFamilyInput,
  resolved: ResuxFontStrategy,
): void {
  if (typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  const name = sanitizeFontFamilyName(input.name) || String(input.name);
  const key = `${name}|${input.strategy}|${resolved}`;
  if (warnedModuleDeferIgnored.has(key)) {
    return;
  }
  warnedModuleDeferIgnored.add(key);
  console.warn(
    `[resux] Warning: fonts.deferUntilPageLoad (true) is ignored for fonts.families["${name}"] because the family sets strategy ("${input.strategy}"). The family wins, so it loads as "${resolved}"; remove one of the two if that is not what you meant.`,
  );
}

/**
 * Warns when a family declares both `strategy` and `deferUntilPageLoad`.
 *
 * The two keys answer the same question and `deferUntilPageLoad` is read first, so a project that changed `strategy`
 * while `deferUntilPageLoad` stayed true saw no change and nothing said why - two client sites shipped that way and
 * cost an hour of blaming the deploy. The warning names the winner, not only the conflict, because the winner's value
 * is the thing the project has to change.
 */
function warnAboutStrategyConflicts(
  families: ResuxFontFamilyInput[],
  options: ResuxFontsModuleOptions,
): void {
  if (typeof console === "undefined" || typeof console.warn !== "function") {
    return;
  }
  for (const family of families) {
    if (family.strategy === undefined || family.deferUntilPageLoad === undefined) {
      continue;
    }
    const name = sanitizeFontFamilyName(family.name) || String(family.name);
    const winner = family.deferUntilPageLoad === true ? "deferUntilPageLoad" : "strategy";
    const key = `${name}|${winner}|${family.strategy}|${String(family.deferUntilPageLoad)}`;
    if (warnedStrategyConflicts.has(key)) {
      continue;
    }
    warnedStrategyConflicts.add(key);
    const resolved = resolveFamilyStrategy(family, options);
    console.warn(
      winner === "deferUntilPageLoad"
        ? `[resux] Warning: fonts.families["${name}"] sets both strategy ("${family.strategy}") and deferUntilPageLoad (true). deferUntilPageLoad wins, so the family loads as "${resolved}"; remove strategy or set deferUntilPageLoad to false to use it.`
        : `[resux] Warning: fonts.families["${name}"] sets both strategy ("${family.strategy}") and deferUntilPageLoad (false). strategy wins, so the family loads as "${resolved}"; remove deferUntilPageLoad to make that explicit.`,
    );
  }
}

function resolveProvider(input: ResuxFontFamilyInput): ResuxFontProvider {
  const urls = fontFamilySourceUrls(input);
  const inferred: ResuxFontProvider = urls.length > 0
    ? (urls.every((url) => /^https?:\/\//i.test(url.trim())) ? "remote" : "local")
    : "google";
  // An unknown provider used to fall through to the inference above, which ends at "google", so a typo sent the
  // request to a provider the project had not named. Absent still takes the inference: a family with a src and no
  // provider is asking for exactly that.
  return readOneOf(input.provider, RESUX_FONT_PROVIDERS, `fonts.families["${input.name}"].provider`, inferred);
}

function fontFamilySourceUrls(input: ResuxFontFamilyInput): string[] {
  const faces = Array.isArray(input.faces) && input.faces.length > 0
    ? input.faces
    : input.src ? [{ src: input.src }] : [];
  const urls: string[] = [];
  for (const face of faces) {
    const entries = Array.isArray(face.src) ? face.src : [face.src];
    for (const entry of entries) {
      const url = typeof entry === "string" ? entry : entry?.url;
      if (typeof url === "string" && url.trim()) {
        urls.push(url.trim());
      }
    }
  }
  return urls;
}

const FONT_FILE_EXTENSION = /\.(?:woff2?|ttf|otf|eot)$/i;

async function listFontFiles(directory: string, prefix = ""): Promise<string[]> {
  const { existsSync, readdirSync } = await import("node:fs");
  const path = await import("node:path");
  if (!existsSync(directory)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...(await listFontFiles(path.join(directory, entry.name), relative)));
    } else if (FONT_FILE_EXTENSION.test(entry.name)) {
      found.push(relative);
    }
  }
  return found;
}

/**
 * A Google-hosted family is linked from fonts.googleapis.com at runtime when this build self-hosted no files for it,
 * so a build that ships one says so instead of leaving the request to be discovered in production. It stays a
 * warning: an app that is happy serving Google fonts should still build.
 */
async function warnAboutGoogleHostedFamilies(
  families: ResuxFontFamilyInput[],
  appRoot: string,
  outDir: string,
  queries: Map<string, string>,
): Promise<void> {
  const path = await import("node:path");
  const remoteFamilies = families.filter(
    (family) => resolveProvider(family) === "google" && fontFamilySourceUrls(family).length === 0,
  );
  if (!remoteFamilies.length) return;
  const built = await listFontFiles(path.join(outDir, "public"));
  const shipped = new Set(await listFontFiles(path.join(appRoot, "public")));
  // The build self-hosted files for the declared families, so the runtime link is not the route the page takes and
  // there is nothing to check.
  if (built.some((file) => !shipped.has(file))) return;
  const names = remoteFamilies
    .map((family) => sanitizeFontFamilyName(family.name))
    .filter((name): name is string => Boolean(name));
  if (!names.length) return;

  // The runtime link is the only route left for these families, so whether Google serves it decides whether the
  // declaration is honoured at all. A family Google does not serve is a declaration the page cannot keep - a typo, or a
  // family the provider retired - and it is refused rather than warned about: the page would fall back to a system font
  // with nothing said, which is the substitution honour-or-refuse forbids. A probe that could not reach Google is not
  // evidence about the family, and an outage on Google's side must not stop a build that serves the right font once it
  // is back, so that case keeps the link and says the check could not run.
  const probes = await Promise.all(names.map(async (name) => ({
    name,
    probe: await probeGoogleStylesheet(queries.get(name) ?? googleFamilySegment(name)),
  })));
  const { unserved, unchecked } = classifyDeclaredGoogleFamilies(probes);
  if (unserved.length > 0) {
    throw new ResuxFontScanError([
      `[resux:fonts] Google does not serve the font ${unserved.length === 1 ? "family" : "families"} ${unserved.map((name) => `"${name}"`).join(", ")}, declared in the fonts families in resux.config.ts.`,
      "This build self-hosted no font files for it, so the page would request it from fonts.googleapis.com at runtime and get nothing back, rendering in whatever the browser falls back to.",
      "Check the spelling of the family name against Google Fonts. If it is right and Google no longer serves it, self-host the files with { name: ..., provider: \"local\", src: ... }, or remove the family.",
    ].join("\n"));
  }

  const label = names.length === 1 ? "family" : "families";
  const pronoun = names.length === 1 ? "it" : "them";
  console.warn(
    `[resux] Warning: font ${label} ${names.map((name) => `"${name}"`).join(", ")} ${names.length === 1 ? "is" : "are"} Google-hosted and this build self-hosted no font files, so the page will request ${pronoun} from fonts.googleapis.com at runtime. To serve the fonts from your own origin, declare the family in the CSS the scan reads, or self-host the files and configure the family with provider: 'local' and src.`
    + (unchecked.length > 0
      ? ` This build could not reach fonts.googleapis.com to check that it serves ${unchecked.length === 1 ? "it" : "them"}, so the link is kept and the page loads ${unchecked.length === 1 ? "that family" : "those families"} once Google answers.`
      : ""),
  );
}

/**
 * The `family=` query for each Google family. A family with no configured weights asks Google for a variable range,
 * because a bare family name serves one static face and every other weight on the page renders at it: at 700 the same
 * string measures 2.91% narrower than the variable face renders it. The range is probed first, since it is only valid
 * for a variable family and a 400 on the stylesheet link leaves the page with no font at all.
 */
async function resolveGoogleFamilyQueries(families: ResuxFontFamilyInput[]): Promise<Map<string, string>> {
  const queries = new Map<string, string>();
  for (const family of families) {
    const name = sanitizeFontFamilyName(family.name);
    if (!name || queries.has(name)) {
      continue;
    }
    const segment = googleFamilySegment(name);
    const declared = Array.isArray(family.weights)
      ? family.weights
        .map((weight) => normalizeWeight(weight))
        .filter((weight): weight is string => Boolean(weight))
      : [];
    if (declared.length > 0) {
      queries.set(name, `${segment}:wght@${[...new Set(declared)].sort(compareNormalizedWeights).join(";")}`);
      continue;
    }
    const probe = await probeVariableWeightRange(name);
    if (!probe.reachable) {
      console.warn(
        `[resux] Warning: font family "${name}" configures no weights and this build could not reach fonts.googleapis.com to find out whether it serves a variable weight range, so the page will request the family's default weight only. Name the weights the app uses, for example weights: [400, 700], or build with network access.`,
      );
    }
    queries.set(name, probe.range ? `${segment}:wght@${probe.range}` : segment);
  }
  return queries;
}

/** Every weight a number, so a configured range and a declared weight can be compared as sets. */
function expandWeight(value: string): number[] {
  const [start, end] = value.split("..");
  const first = Number(start);
  const last = end === undefined ? first : Number(end);
  if (!Number.isFinite(first) || !Number.isFinite(last)) {
    return [];
  }
  return Array.from({ length: Math.max(0, last - first) + 1 }, (_, index) => first + index);
}

/** The weights a configured family actually serves: its `weights`, or the weights on its faces. */
function configuredFamilyWeights(family: ResuxFontFamilyInput): string[] {
  const declared = Array.isArray(family.weights)
    ? family.weights.map((weight) => normalizeWeight(weight))
    : normalizeFaces(family).map((face) => normalizeWeight(face.weight ?? family.weight ?? 400));
  const weights = declared.filter((weight): weight is string => Boolean(weight));
  return [...new Set(weights)].sort(compareNormalizedWeights);
}

/**
 * A family that serves a discrete set of weights cannot serve a weight it does not name: the browser snaps the request
 * to the nearest face it does have, so text comes out wider or narrower than the design asked for and nothing says so.
 * This is the half the framework cannot decide for the app, so it says it out loud at build time.
 */
async function warnAboutWeightCoverage(
  families: ResuxFontFamilyInput[],
  rootDir: string,
  queries: Map<string, string>,
): Promise<void> {
  const used = await scanDeclaredWeights(rootDir).catch(() => [] as string[]);
  const usedNumbers = new Set<number>();
  for (const weight of used) {
    for (const number of expandWeight(weight)) {
      usedNumbers.add(number);
    }
  }
  if (usedNumbers.size === 0) {
    return;
  }
  const usedList = [...usedNumbers].sort((left, right) => left - right).join(", ");
  for (const family of families) {
    const name = sanitizeFontFamilyName(family.name);
    if (!name) {
      continue;
    }
    const declared = configuredFamilyWeights(family);
    if (declared.length === 0) {
      // A probed variable range covers every weight, so there is nothing to warn about.
      if ((queries.get(name) ?? "").includes(":wght@")) {
        continue;
      }
      if (usedNumbers.size > 1) {
        console.warn(
          `[resux] Warning: font family "${name}" configures no weights and the app asks for weights ${usedList}, so every one of them renders at the family's default weight. Name the weights the app uses, for example weights: [${[...usedNumbers].sort((left, right) => left - right).slice(0, 3).join(", ")}].`,
        );
      }
      continue;
    }
    const covered = new Set<number>();
    for (const weight of declared) {
      for (const number of expandWeight(weight)) {
        covered.add(number);
      }
    }
    const missing = [...usedNumbers].filter((number) => !covered.has(number)).sort((left, right) => left - right);
    if (missing.length > 0) {
      const plural = missing.length === 1 ? "it" : "them";
      console.warn(
        `[resux] Warning: font family "${name}" is configured with weights ${declared.join(", ")} and the app asks for ${missing.join(", ")}, which will render at the nearest configured weight. Add ${plural} to the family's weights, or configure a range that covers ${plural}.`,
      );
    }
  }
}

function addGoogleFontGroup(
  families: ResuxFontFamilyInput[],
  strategy: ResuxFontStrategy,
  headLinks: Array<Record<string, string>>,
  headScripts: Array<Record<string, string>>,
  headNoscripts: Array<Record<string, unknown>>,
  queries: Map<string, string>,
): void {
  const normalized = families
    .map((family) => normalizeFamily(family, queries.get(sanitizeFontFamilyName(family.name))))
    .filter((family): family is string => Boolean(family));
  if (!normalized.length) {
    return;
  }

  const href = buildGoogleFontsHref(
    normalized,
    families.find((family) => family.display)?.display,
  );

  if (strategy === "eager") {
    headLinks.push({ rel: "stylesheet", href });
    return;
  }

  headLinks.push({ rel: "preload", as: "style", href });
  headNoscripts.push({
    link: [{ rel: "stylesheet", href }],
  });

  if (strategy === "preload") {
    headLinks.push({
      rel: "stylesheet",
      href,
      media: "print",
      onload: "this.media='all'",
      "data-resux-font-async": "true",
    });
    return;
  }

  headLinks.push({
    rel: "stylesheet",
    href,
    media: "print",
    "data-resux-font-lazy": "true",
  });
  headScripts.push({
    "data-resux-font-loader": "true",
    innerHTML: "(function(){function loadFonts(){document.querySelectorAll('link[data-resux-font-lazy=\"true\"]').forEach(function(link){link.media='all';});}if(document.readyState==='complete'){loadFonts();}else{window.addEventListener('load',loadFonts,{once:true});}})();",
  });
}

function normalizeSourceUrl(value: unknown): string | null {
  const url = String(value || "").trim();
  if (!url || /[\u0000-\u001F\u007F]/.test(url) || /^(?:javascript|vbscript):/i.test(url)) {
    return null;
  }
  if (
    url.startsWith("/")
    || url.startsWith("./")
    || url.startsWith("../")
    || /^https?:\/\//i.test(url)
    || /^data:font\//i.test(url)
  ) {
    return url.replace(/[\r\n"'()\\]/g, (character) => encodeURIComponent(character));
  }
  return null;
}

function inferFontFormat(url: string): ResuxFontSourceInput["format"] | undefined {
  const path = url.split(/[?#]/, 1)[0].toLowerCase();
  if (path.endsWith(".woff2")) return "woff2";
  if (path.endsWith(".woff")) return "woff";
  if (path.endsWith(".ttf")) return "truetype";
  if (path.endsWith(".otf")) return "opentype";
  if (path.endsWith(".eot")) return "embedded-opentype";
  return undefined;
}

function normalizeSources(
  input: string | ResuxFontSourceInput | Array<string | ResuxFontSourceInput>,
): ResuxFontSourceInput[] {
  const entries = Array.isArray(input) ? input : [input];
  const sources: ResuxFontSourceInput[] = [];
  for (const entry of entries) {
    const source = typeof entry === "string" ? { url: entry } : entry;
    const url = normalizeSourceUrl(source?.url);
    if (!url) continue;
    const format = source?.format && VALID_FORMATS.has(source.format)
      ? source.format
      : inferFontFormat(url);
    sources.push({ url, ...(format ? { format } : {}) });
  }
  return sources.sort((left, right) => fontSourcePriority(left.format) - fontSourcePriority(right.format));
}

function fontSourcePriority(format: ResuxFontSourceInput["format"]): number {
  if (format === "woff2") return 0;
  if (format === "woff") return 1;
  if (format === "opentype") return 2;
  if (format === "truetype") return 3;
  if (format === "embedded-opentype") return 4;
  return 5;
}

function normalizeFaces(family: ResuxFontFamilyInput): ResuxFontFaceInput[] {
  if (Array.isArray(family.faces) && family.faces.length > 0) {
    return family.faces.filter((face) => Boolean(face?.src));
  }
  if (!family.src) {
    return [];
  }
  // A family with one src and several weights serves each of them from that file, so it needs one @font-face per
  // weight. Emitting a single face at the first weight left every other weight to the browser's synthetic bold.
  const src = family.src;
  const weights = Array.isArray(family.weights) && family.weights.length > 0
    ? family.weights
    : [family.weight ?? 400];
  return weights.map((weight) => ({
    src,
    weight,
    style: family.style,
    display: family.display,
    unicodeRange: family.unicodeRange,
    preload: family.preload,
    axes: family.axes,
  }));
}

function escapeCssString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function normalizeUnicodeRange(value: unknown): string | null {
  const range = String(value || "").trim();
  if (!range) return null;
  const tokens = range.split(",").map((token) => token.trim()).filter(Boolean);
  if (!tokens.length) return null;

  const normalized: string[] = [];
  for (const token of tokens) {
    const wildcard = /^U\+([0-9A-F]{0,5})(\?{1,6})$/i.exec(token);
    if (wildcard) {
      const prefix = wildcard[1];
      const wildcards = wildcard[2];
      if (prefix.length + wildcards.length > 6) return null;
      const min = Number.parseInt((prefix + "0".repeat(wildcards.length)) || "0", 16);
      const max = Number.parseInt((prefix + "F".repeat(wildcards.length)) || "0", 16);
      if (max > 0x10FFFF || min > max) return null;
      normalized.push(`U+${prefix.toUpperCase()}${wildcards}`);
      continue;
    }

    const explicit = /^U\+([0-9A-F]{1,6})(?:-([0-9A-F]{1,6}))?$/i.exec(token);
    if (!explicit) return null;
    const start = Number.parseInt(explicit[1], 16);
    const end = explicit[2] ? Number.parseInt(explicit[2], 16) : start;
    if (start > 0x10FFFF || end > 0x10FFFF || start > end) return null;
    normalized.push(explicit[2]
      ? `U+${explicit[1].toUpperCase()}-${explicit[2].toUpperCase()}`
      : `U+${explicit[1].toUpperCase()}`);
  }
  return normalized.join(", ");
}

function sourceCss(sources: ResuxFontSourceInput[]): string {
  return sources.map((source) => {
    const format = source.format ? ` format("${source.format}")` : "";
    return `url("${escapeCssString(source.url)}")${format}`;
  }).join(", ");
}

function fontMimeType(format: ResuxFontSourceInput["format"]): string | undefined {
  if (format === "woff2") return "font/woff2";
  if (format === "woff") return "font/woff";
  if (format === "truetype") return "font/ttf";
  if (format === "opentype") return "font/otf";
  if (format === "embedded-opentype") return "application/vnd.ms-fontobject";
  return undefined;
}

function normalizeCssVariable(value: unknown): string | null {
  const variable = typeof value === "string" ? value.trim() : "";
  if (!variable) return null;
  return /^--[A-Za-z_][\w-]*$/.test(variable) ? variable : null;
}

function sanitizeAxisTag(value: unknown): string | null {
  const tag = typeof value === "string" ? value.trim() : "";
  if (/^\w{4}$/.test(tag)) {
    return tag;
  }
  return null;
}

function formatVariationSettings(
  axes?: Record<string, unknown>,
): string | null {
  if (!axes || typeof axes !== "object") return null;
  const settings: string[] = [];

  for (const [key, value] of Object.entries(axes)) {
    const tag = sanitizeAxisTag(key);
    if (!tag) continue;

    if (Array.isArray(value)) {
      if (
        value.length === 2 &&
        Number.isFinite(Number(value[0])) &&
        Number.isFinite(Number(value[1]))
      ) {
        settings.push(`"${tag}" ${Number(value[0])} ${Number(value[1])}`);
      }
    } else if (
      (typeof value === "number" || (typeof value === "string" && value.trim() !== "")) &&
      Number.isFinite(Number(value))
    ) {
      settings.push(`"${tag}" ${Number(value)}`);
    }
  }

  return settings.length ? settings.join(", ") : null;
}

/**
 * A family's `variable` option defines a CSS custom property, and a google family is a family like any other: the
 * documented pattern is a google family with `variable: '--font-inter'` and a stylesheet that reads `var(--font-inter)`.
 * Self-hosted families already get their rule from buildCustomFontStyles, so this covers the google ones.
 */
function buildFamilyVariableRule(families: ResuxFontFamilyInput[]): string {
  const variables: string[] = [];
  for (const family of families) {
    const familyName = sanitizeFontFamilyName(family.name);
    const variable = normalizeCssVariable(family.variable);
    if (!familyName || !variable) continue;
    const fallbackNames = (family.fallbacks || [])
      .map((fallback) => sanitizeFontFamilyName(fallback))
      .filter(Boolean)
      .map((fallback) => `"${escapeCssString(`${familyName} fallback: ${fallback}`)}"`);
    const stack = [`"${escapeCssString(familyName)}"`, ...fallbackNames];
    variables.push(`${variable}: ${stack.join(", ")};`);
  }
  return variables.length ? `:root { ${variables.join(" ")} }` : "";
}

function buildCustomFontStyles(
  families: ResuxFontFamilyInput[],
  options: ResuxFontsModuleOptions,
  headLinks: Array<Record<string, string>>,
): { initialCss: string; lazyCss: string } {
  const initialRules: string[] = [];
  const lazyRules: string[] = [];
  const variables: string[] = [];
  const preloaded = new Set<string>();

  for (const family of families) {
    const familyName = sanitizeFontFamilyName(family.name);
    if (!familyName) continue;
    const strategy = resolveFamilyStrategy(family, options);
    const familyDisplay = normalizeDisplay(family.display);
    const variable = normalizeCssVariable(family.variable);
    if (variable) {
      const fallbackNames = (family.fallbacks || [])
        .map((fallback) => sanitizeFontFamilyName(fallback))
        .filter(Boolean)
        .map((fallback) => {
          const alias = escapeCssString(`${familyName} fallback: ${fallback}`);
          return `"${alias}"`;
        });
      const stack = [`"${escapeCssString(familyName)}"`, ...fallbackNames];
      variables.push(`${variable}: ${stack.join(", ")};`);
    }

    for (const face of normalizeFaces(family)) {
      const sources = normalizeSources(face.src);
      if (!sources.length) continue;
      const display = normalizeDisplay(face.display ?? familyDisplay);
      const weight = normalizeCssWeight(face.weight ?? family.weight);
      const style = normalizeStyle(face.style ?? family.style);
      const rawUnicodeRange = face.unicodeRange ?? family.unicodeRange;
      const unicodeRange = normalizeUnicodeRange(rawUnicodeRange);
      if (rawUnicodeRange != null && String(rawUnicodeRange).trim() && !unicodeRange) {
        continue;
      }
      const declarations = [
        `font-family: "${escapeCssString(familyName)}"`,
        `src: ${sourceCss(sources)}`,
        `font-weight: ${weight}`,
        `font-style: ${style}`,
        `font-display: ${display}`,
      ];
      if (unicodeRange) {
        declarations.push(`unicode-range: ${unicodeRange}`);
      }
      const variationSettings = formatVariationSettings(face.axes ?? family.axes);
      if (variationSettings) {
        declarations.push(`font-variation-settings: ${variationSettings}`);
      }
      const rule = `@font-face { ${declarations.join("; ")}; }`;
      (strategy === "lazy" ? lazyRules : initialRules).push(rule);

      // An italic (or oblique) file is only fetched when italic text renders, so preloading it by
      // default spends critical-path budget on a file most pages never ask for. A face or family that
      // says preload: true still gets it.
      const italicFace = style === "italic" || style === "oblique";
      const requestedPreload = face.preload ?? family.preload;
      const shouldPreload = requestedPreload ?? (strategy === "preload" && !italicFace);
      if (!shouldPreload || strategy === "lazy") continue;
      const preferred = sources[0];
      if (!preferred || preloaded.has(preferred.url)) continue;
      preloaded.add(preferred.url);
      const type = fontMimeType(preferred.format);
      headLinks.push({
        rel: "preload",
        as: "font",
        href: preferred.url,
        crossorigin: "",
        ...(type ? { type } : {}),
      });
    }
  }

  if (variables.length > 0) {
    initialRules.push(`:root { ${variables.join(" ")} }`);
  }
  return {
    initialCss: initialRules.join("\n"),
    lazyCss: lazyRules.join("\n"),
  };
}

function createLazyCustomFontLoader(css: string): string {
  const serializedCss = JSON.stringify(css);
  return `(function(){var css=${serializedCss};function load(){if(!css||document.querySelector('style[data-resux-font-lazy-runtime="true"]'))return;var style=document.createElement('style');style.setAttribute('data-resux-font-lazy-runtime','true');style.textContent=css;document.head.appendChild(style);}if(document.readyState==='complete'){load();}else{window.addEventListener('load',load,{once:true});}})();`;
}

const fontMetricsCache = new Map<string, Promise<FontFamilyMetrics | null>>();

async function loadCachedFamilyMetrics(
  familyName: string,
): Promise<FontFamilyMetrics | null> {
  const cached = fontMetricsCache.get(familyName);
  if (cached) {
    return cached;
  }
  const lookup = loadFontaine()
    .then(({ getMetricsForFamily }) => Promise.resolve(getMetricsForFamily(familyName)))
    .catch(() => null);
  fontMetricsCache.set(familyName, lookup);
  return lookup;
}

async function resolveFallbackFontRules(
  families: ResuxFontFamilyInput[],
): Promise<string[]> {
  const rules: string[] = [];
  const entries = families.filter(
    (family) => Array.isArray(family.fallbacks) && family.fallbacks.length > 0,
  );

  if (entries.length === 0) {
    return rules;
  }

  const { generateFontFace } = await loadFontaine();

  const familyResults = await Promise.all(
    entries.map(async (family) => {
      const familyName = sanitizeFontFamilyName(family.name);
      if (!familyName) {
        return [];
      }
      const metrics = await loadCachedFamilyMetrics(familyName);
      if (!metrics) {
        return [];
      }

      const rawFallbacks = (family.fallbacks || [])
        .map((fallback) => sanitizeFontFamilyName(fallback))
        .filter(Boolean);
      const uniqueFallbacks = [...new Set(rawFallbacks)];

      const fallbackRules = await Promise.all(
        uniqueFallbacks.map(async (fallbackName) => {
          try {
            const fallbackMetrics = await loadCachedFamilyMetrics(fallbackName);
            const rule = generateFontFace(metrics, {
              name: `${familyName} fallback: ${fallbackName}`,
              font: fallbackName,
              metrics: fallbackMetrics ?? undefined,
            });
            return rule ? rule.trim() : null;
          } catch {
            return null;
          }
        }),
      );

      return fallbackRules.filter((rule): rule is string => Boolean(rule));
    }),
  );

  for (const group of familyResults) {
    rules.push(...group);
  }

  return [...new Set(rules)];
}

function mapConfiguredFamilyToFontless(family: ResuxFontFamilyInput): any[] {
  const familyName = sanitizeFontFamilyName(family.name);
  if (!familyName) return [];

  const faces = normalizeFaces(family);
  if (faces.length > 0) {
    return faces.map((face) => {
      const sources = normalizeSources(face.src);
      const src = sources.length === 1 ? sources[0].url : sources.map((s) => s.url);
      return {
        name: familyName,
        src,
        ...(face.weight !== undefined || family.weight !== undefined ? { weight: face.weight ?? family.weight } : {}),
        ...(face.style !== undefined || family.style !== undefined ? { style: face.style ?? family.style } : {}),
        ...(face.display !== undefined || family.display !== undefined ? { display: face.display ?? family.display } : {}),
        ...(face.unicodeRange !== undefined || family.unicodeRange !== undefined ? { unicodeRange: face.unicodeRange ?? family.unicodeRange } : {}),
        ...(face.preload !== undefined || family.preload !== undefined ? { preload: face.preload ?? family.preload } : {}),
        ...(family.fallbacks ? { fallbacks: family.fallbacks } : {}),
      };
    });
  }

  const provider = resolveProvider(family);
  return [{
    name: familyName,
    ...(provider !== "remote" ? { provider } : {}),
    ...(family.weights ? { weights: family.weights } : {}),
    ...(family.display ? { display: family.display } : {}),
    ...(family.preload !== undefined ? { preload: family.preload } : {}),
    ...(family.fallbacks ? { fallbacks: family.fallbacks } : {}),
  }];
}

/**
 * Scanning runs in Resux's own pipeline. The compiler turns `<style>` blocks into component CSS and ships `assets/`
 * and `public/` as static files, so fontless' Vite transform never sees an app's `font-family` declaration. This walks
 * those sources instead, resolves each family through the providers the project enabled, and emits the files into
 * `public/_resux/fonts`, where the dev server and the build both serve them.
 */
const FONT_SCAN_VERSION = "1";

async function selfHostScannedFonts(
  options: ResuxFontsModuleOptions,
  resux: { rootDir?: string },
  configuredFamilies: ResuxFontFamilyInput[],
): Promise<{ css: string; unresolved: ResuxFontFamilyInput[]; leftToBrowser: string[] }> {
  const rootDir = typeof resux.rootDir === "string" ? resux.rootDir : "";
  if (!rootDir || options.autoScan === false) {
    return { css: "", unresolved: [], leftToBrowser: [] };
  }

  const scanConfig: FontScanConfig = options.scan ?? {};
  // A typo in either switch used to pick a different default: the build either stopped or shipped nothing for a
  // family depending on which word was misspelled. Both are read here, where the module decides them, and the value
  // that reaches the scan is the value that was validated.
  const scanOnError = readOneOf(scanConfig.onError, ["error", "warn"] as const, "fonts.scan.onError", "warn");
  const scanOnLicenceMissing = readOneOf(
    scanConfig.onLicenceMissing,
    ["error", "warn", "skip"] as const,
    "fonts.scan.onLicenceMissing",
    "skip",
  );
  const discovered = await scanFontDeclarations(rootDir, {
    ignore: scanConfig.ignore,
    configured: configuredFamilies
      .map((family) => sanitizeFontFamilyName(family.name))
      .filter(Boolean),
  });
  if (discovered.length === 0) {
    return { css: "", unresolved: [], leftToBrowser: [] };
  }

  const { resolve, fingerprint } = await createProviderResolver(
    options.providers as Record<string, unknown> | undefined,
  );
  const result = await emitScannedFonts({
    rootDir,
    families: discovered,
    resolve,
    fingerprint,
    version: FONT_SCAN_VERSION,
    request: scannedFontRequest(options.defaults, (value) => normalizeWeight(value as number | string)),
    cacheDir: scanConfig.cacheDir,
    onError: scanOnError,
    onLicenceMissing: scanOnLicenceMissing,
    // A build that self-hosts fonts says which families it wrote, so the work is visible rather than assumed.
    log: (message: string) => console.log(message),
  });

  return {
    css: result.css,
    // A family the scan could not self-host keeps the runtime stylesheet link the app had before.
    unresolved: result.unresolved.map((name) => ({ name, provider: "google" as const })),
    // A family no provider has gets no runtime link either: the request could never succeed, and the page already
    // falls back to a system font for that name.
    leftToBrowser: result.leftToBrowser,
  };
}

export default /* @__PURE__ */ defineResuxModule<ResuxFontsModuleOptions>({
  defaults: {
    google: [],
    families: [],
    preconnect: true,
    strategy: DEFAULT_FONT_STRATEGY,
    deferUntilPageLoad: false,
    autoScan: true,
  },
  async setup(options, resux) {
    const legacyGoogleFamilies = Array.isArray(options.google) ? options.google : [];
    const configuredFamilies = Array.isArray(options.families) ? options.families : [];

    if (options.autoScan !== false && typeof (resux as any).addVitePlugin === "function") {
      const familiesToMap = [
        ...configuredFamilies,
        ...legacyGoogleFamilies.map((family) => ({ ...family, provider: "google" as const })),
      ];
      const mappedFamilies = familiesToMap.flatMap(mapConfiguredFamilyToFontless);
      const fontlessOptions: Record<string, unknown> = {};

      if (options.devtools !== undefined) {
        fontlessOptions.devtools = options.devtools;
      }
      if (options.defaults !== undefined) {
        fontlessOptions.defaults = options.defaults;
      }
      if (options.providers !== undefined) {
        const normalizedProviders: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(options.providers)) {
          // The key is a provider name fontless is asked to configure, and an unknown one used to be forwarded as a
          // provider named after the typo: `providers: { googel: false }` turned off a provider that does not exist and
          // left the real one on.
          assertOneOf(key, RESUX_FONT_PROVIDER_KEYS, "fonts.providers key");
          if (key === "local") continue;
          if (typeof val === "boolean") {
            if (val === false) normalizedProviders[key] = false;
          } else if (typeof val === "function") {
            normalizedProviders[key] = val;
          } else if (val && typeof val === "object") {
            fontlessOptions[key] = val;
          }
        }
        if (Object.keys(normalizedProviders).length > 0) {
          fontlessOptions.providers = normalizedProviders;
        }
      }
      if (mappedFamilies.length > 0) {
        fontlessOptions.families = mappedFamilies;
      }

      const { fontless } = await loadFontless();
      const plugins = fontless(fontlessOptions as any);
      const pluginList = Array.isArray(plugins) ? plugins.flat() : [plugins];
      for (const plugin of pluginList) {
        if (plugin) {
          const originalTransform = (plugin as any).transform;
          if (typeof originalTransform === "function") {
            (plugin as any).transform = async function (code: string, id: string, ...rest: any[]) {
              if (id.endsWith(".vue") || id.includes("vue&type=style")) {
                const styleBlocks = Array.from(
                  code.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi),
                  (match) => match[1],
                ).filter(Boolean);
                await Promise.all(
                  styleBlocks.map((styleContent) =>
                    originalTransform.call(this, styleContent, `${id}.css`, ...rest),
                  ),
                );
              }
              return originalTransform.call(this, code, id, ...rest);
            };
          }
          (resux as any).addVitePlugin(plugin);
        }
      }
    }

    // Scanning only runs for a real app root. Keeping the no-op branch synchronous matters: a mock context without a
    // root (and the runtime import of this module in a page) must not defer the head this module registers.
    const canScan = options.autoScan !== false
      && typeof (resux as { rootDir?: unknown }).rootDir === "string"
      && Boolean((resux as { rootDir?: string }).rootDir);
    const scanned = canScan
      ? await selfHostScannedFonts(
        options,
        resux as unknown as { rootDir?: string },
        [...configuredFamilies, ...legacyGoogleFamilies],
      )
      : { css: "", unresolved: [] as ResuxFontFamilyInput[], leftToBrowser: [] as string[] };

    const googleFamilies = [
      ...legacyGoogleFamilies,
      ...configuredFamilies.filter((family) => resolveProvider(family) === "google"),
    ];
    // Families the scan could not self-host keep a runtime stylesheet link instead of a local file.
    const runtimeGoogleFamilies = [...googleFamilies, ...scanned.unresolved];
    // The probe needs a network round trip, so it only runs where the build already talks to Google: a mock context
    // without a root directory keeps the plain family name it always had.
    const googleQueries = canScan
      ? await resolveGoogleFamilyQueries(runtimeGoogleFamilies)
      : new Map<string, string>();
    const customFamilies = configuredFamilies.filter((family) => resolveProvider(family) !== "google");

    if (!runtimeGoogleFamilies.length && !customFamilies.length && !scanned.css) {
      return;
    }

    if (googleFamilies.length > 0) {
      const familiesToCheck = [...googleFamilies];
      resux.hook("build:done", ({ appRoot, outDir }) => warnAboutGoogleHostedFamilies(familiesToCheck, appRoot, outDir, googleQueries));
    }

    const allFamilies = [...legacyGoogleFamilies, ...configuredFamilies];
    warnAboutStrategyConflicts(allFamilies, options);
    if (canScan) {
      const scanRoot = (resux as unknown as { rootDir?: string }).rootDir;
      if (scanRoot) {
        await warnAboutWeightCoverage(allFamilies, scanRoot, googleQueries);
      }
    }
    const familiesWithFallbacks = allFamilies.filter(
      (family) => Array.isArray(family.fallbacks) && family.fallbacks.length > 0,
    );

    const applyModule = (fallbackRules: string[] = []) => {
      const groups: Record<ResuxFontStrategy, ResuxFontFamilyInput[]> = {
        eager: [],
        preload: [],
        lazy: [],
      };

      for (const family of runtimeGoogleFamilies) {
        groups[resolveFamilyStrategy(family, options)].push(family);
      }

      const headLinks: Array<Record<string, string>> = [];
      const headScripts: Array<Record<string, string>> = [];
      const headNoscripts: Array<Record<string, unknown>> = [];

      if (runtimeGoogleFamilies.length > 0 && options.preconnect !== false) {
        headLinks.push(
          { rel: "preconnect", href: "https://fonts.googleapis.com" },
          { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "" },
        );
      }

      addGoogleFontGroup(groups.eager, "eager", headLinks, headScripts, headNoscripts, googleQueries);
      addGoogleFontGroup(groups.preload, "preload", headLinks, headScripts, headNoscripts, googleQueries);
      addGoogleFontGroup(groups.lazy, "lazy", headLinks, headScripts, headNoscripts, googleQueries);

      const customStyles = buildCustomFontStyles(customFamilies, options, headLinks);
      if (customStyles.lazyCss) {
        headScripts.push({
          "data-resux-font-lazy-custom-loader": "true",
          innerHTML: createLazyCustomFontLoader(customStyles.lazyCss),
        });
      }

      const combinedInitialCss = [
        buildFamilyVariableRule(googleFamilies),
        customStyles.initialCss,
        scanned.css,
        ...fallbackRules,
      ].filter(Boolean).join("\n");

      if (
        headLinks.length > 0
        || headScripts.length > 0
        || headNoscripts.length > 0
        || combinedInitialCss
      ) {
        resux.addHead({
          link: headLinks,
          ...(combinedInitialCss ? {
            style: [{
              id: "resux-custom-font-faces",
              css: combinedInitialCss,
              children: combinedInitialCss,
              "data-resux-font-faces": "true",
            }],
          } : {}),
          ...(headScripts.length > 0 ? { script: headScripts } : {}),
          ...(headNoscripts.length > 0 ? { noscript: headNoscripts } : {}),
        });
      }

      const providers = [...new Set(allFamilies.map((family) =>
        legacyGoogleFamilies.includes(family) ? "google" : resolveProvider(family)
      ))];

      resux.extendRuntimeConfig({
        public: {
          fonts: {
            provider: providers.length === 1 ? providers[0] : "mixed",
            providers,
            families: allFamilies.map((family) => family.name),
            familyConfigs: allFamilies.map((family) => ({
              name: family.name,
              strategy: resolveFamilyStrategy(family, options),
              deferUntilPageLoad: resolveFamilyStrategy(family, options) === "lazy",
            })),
            strategy: readOneOf(options.strategy, RESUX_FONT_STRATEGIES, "fonts.strategy", "preload"),
            deferUntilPageLoad: options.deferUntilPageLoad ?? false,
          },
        },
      });
    };

    if (familiesWithFallbacks.length === 0) {
      applyModule();
      return;
    }

    return (async () => {
      const fallbackRules = await resolveFallbackFontRules(familiesWithFallbacks);
      applyModule(fallbackRules);
    })();
  },
});
