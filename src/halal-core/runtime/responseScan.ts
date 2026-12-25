import { createHash } from "node:crypto";
import { loadProjectPolicy, type ResuxHalalPolicy } from "../config.js";
import { evaluateHalalRuntimeContent } from "./guard.js";
import type { HalalRefusal } from "./refusal.js";
import { createRuntimeContentFingerprint } from "./reviewedMemory.js";
import type { HalalRuntimeContent, HalalRuntimeDecision } from "./types.js";
import { compareCodeUnits } from "../../core/text.js";
import { maskedHitWindow } from "./generatedShapes.js";

/**
 * Runtime response scanning (keyword layer).
 *
 * The build-time guard only sees source files. Data that appears while the
 * server runs - a database row, an external API payload, a query string
 * echoed into the page - never passes through it. This scanner closes that
 * gap for the two response shapes Resux sends itself: rendered HTML pages
 * and server-handler results. Every unique body is evaluated once with the
 * same rule set the build uses and the verdict is cached by content hash.
 *
 * The AI classification layer is deliberately not wired here yet; this is
 * the deterministic keyword layer only.
 */

export type HalalResponseBodyKind = "html" | "json" | "text";

export interface HalalResponseScanVerdict {
  outcome: "allow" | "warn" | "refuse";
  /** Null when scanning is disabled and nothing was evaluated. */
  decision: HalalRuntimeDecision | null;
  cached: boolean;
  durationMs: number;
  /**
   * Set when the verdict is a refusal because the project's policy could not be loaded. The policy is unknown, so the
   * response is withheld (halal_config_error) rather than scanned on defaults that drop what the project hardened.
   */
  reason?: "halal_config_error";
  /** Set on every refusal: which kind it is, so the 451 can say what happened instead of blaming the content. */
  refusal?: HalalRefusal;
}

export interface HalalResponseScanner {
  isEnabled(): Promise<boolean>;
  scanResponse(input: {
    kind: HalalResponseBodyKind;
    route: string;
    body: string;
  }): Promise<HalalResponseScanVerdict>;
  cacheSize(): number;
}

export interface CreateHalalResponseScannerOptions {
  appRoot: string;
  /** Skip the project config lookup (tests). */
  policy?: ResuxHalalPolicy;
  /** Force on/off regardless of config (tests). */
  enabled?: boolean;
  /** Unique bodies kept in the verdict cache. Default 1000. */
  maxCacheEntries?: number;
  /**
   * Bodies longer than this are not fully inspectable and are refused.
   * Default 500,000 characters. The keyword engine costs roughly 2-3 ms per KB on
   * realistic text and degrades on degenerate uniform input, so the cap
   * bounds how long one uncached response can occupy the event loop.
   */
  maxContentCharacters?: number;
  logger?: (line: string) => void;
}

const DEFAULT_MAX_CACHE_ENTRIES = 1000;
const DEFAULT_MAX_CONTENT_CHARACTERS = 500_000;

/**
 * A body over the limit comes back with `runtime_content_truncated`, because the scan stopped early rather than finding
 * anything. When that is the only finding, the refusal says the body was too large to inspect; when a rule matched as
 * well, the content is what the message names, because something really was found.
 */
/** Attaches why a refusal happened, on the path that decided it and on the path that read it back from the cache. */
function withRefusal(
  verdict: HalalResponseScanVerdict,
  decision: HalalRuntimeDecision,
  characters: number,
  limit: number,
): HalalResponseScanVerdict {
  if (verdict.outcome === "refuse") {
    verdict.refusal = refusalFor(decision, characters, limit);
  }
  return verdict;
}

function refusalFor(decision: HalalRuntimeDecision, characters: number, limit: number): HalalRefusal {
  if (decision.status !== "blocked" && decision.categories.includes("runtime_content_truncated")) {
    return { reason: "content_too_large", limit, characters };
  }
  return { reason: "content" };
}

/** A stable string for the parts of the decision that come from configuration, so key order cannot change the key. */
function stableKeyValue(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      return input.map(sort);
    }
    if (input && typeof input === "object") {
      const record = input as Record<string, unknown>;
      return Object.keys(record)
        // Code-unit order, not locale order: the key has to be the same string on every machine and in every locale, and
        // a locale-aware comparison would make the cache key depend on the environment the server happens to run in.
        .sort(compareCodeUnits)
        .reduce<Record<string, unknown>>((sorted, name) => {
          sorted[name] = sort(record[name]);
          return sorted;
        }, {});
    }
    return input;
  };
  return JSON.stringify(sort(value));
}

function verdictFor(decision: HalalRuntimeDecision | null, cached: boolean, durationMs: number): HalalResponseScanVerdict {
  if (!decision) {
    return { outcome: "allow", decision, cached, durationMs };
  }
  const outcome =
    decision.status === "blocked" || decision.status === "review_required"
      ? "refuse"
      : decision.status === "warning"
        ? "warn"
        : "allow";
  return { outcome, decision, cached, durationMs };
}

/**
 * What matched, for the log line. A refusal with no record of what matched cannot be answered afterwards: the 451 body
 * never echoes the content, so the server log is the only place that question can be answered from. The snippets are
 * the text the rules already report, quoted and capped so one refusal cannot flood the log.
 */
const HIT_WINDOW = 40;
const MAX_HITS_PER_SNIPPET = 2;

/**
 * Where each matched term sits in the body, as the built-output pass prints it: the offset and a window with the
 * matched letters masked. The line already named the pattern, which was not enough to answer a refusal on a runner -
 * four characters, no file, no offset - so the next red names the shape around it, and a match inside a generated name
 * reads as one without a probe round. A snippet that only matched through a normalized variant is counted and not
 * located, because the body does not contain it literally.
 */
function describeHitLocations(body: string, snippets: readonly string[]): string {
  const haystack = body.toLowerCase();
  const parts: string[] = [];
  for (const snippet of snippets.slice(0, 3)) {
    if (!snippet) {
      continue;
    }
    const needle = snippet.toLowerCase();
    const offsets: number[] = [];
    for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
      offsets.push(at);
      if (offsets.length > MAX_HITS_PER_SNIPPET) {
        break;
      }
    }
    if (offsets.length === 0) {
      parts.push(`${JSON.stringify(snippet)} matched through a normalized variant, so it is not at a literal offset in the body`);
      continue;
    }
    const shown = offsets.slice(0, MAX_HITS_PER_SNIPPET)
      .map((at) => `offset ${at}: ${JSON.stringify(maskedHitWindow(body, at, snippet.length, HIT_WINDOW))}`);
    const rest = offsets.length > shown.length ? ` (+${offsets.length - shown.length} more)` : "";
    parts.push(`${JSON.stringify(snippet)} at ${shown.join("; ")}${rest}`);
  }
  return parts.length > 0 ? `, hits: ${parts.join("; ")}` : "";
}

function describeMatchedSnippets(snippets: readonly string[]): string {
  const shown = snippets
    .slice(0, 3)
    .map((snippet) => JSON.stringify(snippet.length > 120 ? `${snippet.slice(0, 120)}...` : snippet));
  const rest = snippets.length > shown.length ? ` (+${snippets.length - shown.length} more)` : "";
  return shown.join(", ") + rest;
}

/** @internal */
export function createHalalResponseScanner(
  options: CreateHalalResponseScannerOptions,
): HalalResponseScanner {
  const maxCacheEntries = options.maxCacheEntries ?? DEFAULT_MAX_CACHE_ENTRIES;
  let resolvedMaxCharacters = options.maxContentCharacters ?? null;

  async function resolveMaxContentCharacters(): Promise<number> {
    if (resolvedMaxCharacters !== null) {
      return resolvedMaxCharacters;
    }
    const policy = await loadPolicy();
    const configured = policy.halalAI?.runtimeScanMaxCharacters;
    resolvedMaxCharacters =
      typeof configured === "number" && Number.isFinite(configured) && configured > 0
        ? Math.floor(configured)
        : DEFAULT_MAX_CONTENT_CHARACTERS;
    return resolvedMaxCharacters;
  }
  const log = options.logger ?? ((line: string) => console.warn(line));
  const cache = new Map<string, HalalRuntimeDecision>();

  let policyPromise: Promise<ResuxHalalPolicy> | null = options.policy
    ? Promise.resolve(options.policy)
    : null;

  function loadPolicy(): Promise<ResuxHalalPolicy> {
    if (!policyPromise) {
      // A rejected promise cached for the life of this scan would keep it broken after the config is fixed, so a
      // failure clears the cache and the next call tries again.
      policyPromise = loadProjectPolicy(options.appRoot).catch((error: unknown) => {
        policyPromise = null;
        throw error;
      });
    }
    return policyPromise;
  }

  async function resolveEnabled(): Promise<boolean> {
    if (typeof options.enabled === "boolean") {
      return options.enabled;
    }
    const policy = await loadPolicy();
    return policy.halalAI?.runtimeScan !== false;
  }

  function readCache(key: string): HalalRuntimeDecision | null {
    const hit = cache.get(key);
    if (!hit) {
      return null;
    }
    // Refresh recency so hot bodies survive eviction.
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }

  function writeCache(key: string, decision: HalalRuntimeDecision): void {
    if (cache.has(key)) {
      cache.delete(key);
    } else if (cache.size >= maxCacheEntries) {
      const oldest = cache.keys().next();
      if (!oldest.done) {
        cache.delete(oldest.value);
      }
    }
    cache.set(key, decision);
  }

  return {
    isEnabled: resolveEnabled,

    cacheSize(): number {
      return cache.size;
    },

    async scanResponse(input): Promise<HalalResponseScanVerdict> {
      const started = Date.now();
      let policy: ResuxHalalPolicy;
      let maxContentCharacters: number;
      try {
        if (!(await resolveEnabled())) {
          return verdictFor(null, false, Date.now() - started);
        }
        [policy, maxContentCharacters] = await Promise.all([
          loadPolicy(),
          resolveMaxContentCharacters(),
        ]);
      } catch (error) {
        // The loader has already cleared its cache, so the next response tries the config again. Nothing is written to
        // the verdict cache: a refusal for a broken config must not outlive the fix.
        log(
          `[resux-halal] halal_config_error: withheld ${input.kind} response for ${input.route} because the project's halal policy could not be loaded (${error instanceof Error ? error.message : String(error)}).`,
        );
        return { outcome: "refuse", decision: null, cached: false, durationMs: Date.now() - started, reason: "halal_config_error", refusal: { reason: "halal_config_error" } };
      }
      const content = {
        kind: (input.kind === "html" ? "dynamic_page" : "api_response") as HalalRuntimeContent["kind"],
        route: input.route,
        text: input.body,
      };
      // The key is the exact input the decision is made from: the canonical serialization of the content the scan reads
      // - kind, route, id, title, text, url, payload, metadata - together with the policy and the ceiling that shaped the
      // decision. Keying it on the body alone let a body judged clean on one route serve an allowed verdict on another
      // route whose path is what the rules match, because the route was never read again: /clean then /casino-deals with
      // the same body came back allowed. The same request to the same route still hits, which is what a cache is for.
      const key = createHash("sha256")
        .update(createRuntimeContentFingerprint(content))
        .update("\n")
        .update(stableKeyValue({ policy, maxContentCharacters }))
        .digest("hex");
      const cachedDecision = readCache(key);
      if (cachedDecision) {
        // A cached verdict is the same refusal as the one that produced it, so it needs the same reason on it: the
        // cache is keyed by body hash, so every repeat of an oversized body lands here, and a verdict that lost its
        // reason on the way through the cache would answer the second request with the message this fix replaced.
        return withRefusal(verdictFor(cachedDecision, true, Date.now() - started), cachedDecision, input.body.length, maxContentCharacters);
      }

      const decision = await evaluateHalalRuntimeContent(
        content,
        {
          policy,
          ai: { enabled: false },
          appRoot: options.appRoot,
          maxContentCharacters,
          // The ceiling counts the body, which is what the project set and what a user can measure.
          bodyCharacters: input.body.length,
        },
      );
      writeCache(key, decision);

      const verdict = withRefusal(verdictFor(decision, false, Date.now() - started), decision, input.body.length, maxContentCharacters);
      if (verdict.outcome !== "allow") {
        log(
          `[resux-halal] runtime response scan ${verdict.outcome === "refuse" ? "withheld" : "allowed with warning"} ` +
          `${input.kind} response for ${input.route} (status: ${decision.status}, categories: ${decision.categories.join(", ") || "none"}` +
          (verdict.refusal?.reason === "content_too_large"
            ? `; body ${input.body.length} characters, over the ${maxContentCharacters}-character limit from halalAI.runtimeScanMaxCharacters`
            : "") +
          (decision.matchedSnippets.length > 0
            ? `, matched: ${describeMatchedSnippets(decision.matchedSnippets)}${describeHitLocations(input.body, decision.matchedSnippets)}`
            : "") +
          ").",
        );
      }
      return verdict;
    },
  };
}

const scannersByRoot = new Map<string, HalalResponseScanner>();

/** One scanner per app root; the server keeps it for the process lifetime.
 * @internal
 */
export function getHalalResponseScanner(appRoot: string): HalalResponseScanner {
  const existing = scannersByRoot.get(appRoot);
  if (existing) {
    return existing;
  }
  const created = createHalalResponseScanner({ appRoot });
  scannersByRoot.set(appRoot, created);
  return created;
}
