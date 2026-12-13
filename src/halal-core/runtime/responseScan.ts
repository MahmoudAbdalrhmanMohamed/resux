import { createHash } from "node:crypto";
import { loadProjectPolicy, type ResuxHalalPolicy } from "../config.js";
import { evaluateHalalRuntimeContent } from "./guard.js";
import type { HalalRefusal } from "./refusal.js";
import type { HalalRuntimeDecision } from "./types.js";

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
function refusalFor(decision: HalalRuntimeDecision, characters: number, limit: number): HalalRefusal {
  if (decision.status !== "blocked" && decision.categories.includes("runtime_content_truncated")) {
    return { reason: "content_too_large", limit, characters };
  }
  return { reason: "content" };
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
 * The verdict for a body together with the refusal it carries. Both paths go through here: the decision the scan just
 * made and the one a cache hit replays. The cache keeps the decision, not the verdict, so attaching the refusal only on
 * the deciding path left every repeat of the same body answering the generic "withheld by the Resux halal compliance
 * check" - the first request said the body was 2,011 characters over a 100-character limit, the second accused the
 * content. The reason is a function of the decision and the body length, so a replay reproduces it exactly.
 */
function verdictWithRefusal(
  decision: HalalRuntimeDecision | null,
  cached: boolean,
  durationMs: number,
  characters: number,
  limit: number,
): HalalResponseScanVerdict {
  const verdict = verdictFor(decision, cached, durationMs);
  if (verdict.outcome === "refuse" && decision) {
    verdict.refusal = refusalFor(decision, characters, limit);
  }
  return verdict;
}

/**
 * What matched, for the log line. A refusal with no record of what matched cannot be answered afterwards: the 451 body
 * never echoes the content, so the server log is the only place that question can be answered from. The snippets are
 * the text the rules already report, quoted and capped so one refusal cannot flood the log.
 */
function describeMatchedSnippets(snippets: readonly string[]): string {
  const shown = snippets
    .slice(0, 3)
    .map((snippet) => JSON.stringify(snippet.length > 120 ? `${snippet.slice(0, 120)}...` : snippet));
  const rest = snippets.length > shown.length ? ` (+${snippets.length - shown.length} more)` : "";
  return shown.join(", ") + rest;
}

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
      const key = createHash("sha256").update(input.body).digest("hex");
      const cachedDecision = readCache(key);
      if (cachedDecision) {
        return verdictWithRefusal(cachedDecision, true, Date.now() - started, input.body.length, maxContentCharacters);
      }

      const decision = await evaluateHalalRuntimeContent(
        {
          kind: input.kind === "html" ? "dynamic_page" : "api_response",
          route: input.route,
          text: input.body,
        },
        {
          policy,
          ai: { enabled: false },
          maxContentCharacters,
        },
      );
      writeCache(key, decision);

      const verdict = verdictWithRefusal(decision, false, Date.now() - started, input.body.length, maxContentCharacters);
      if (verdict.outcome !== "allow") {
        log(
          `[resux-halal] runtime response scan ${verdict.outcome === "refuse" ? "withheld" : "allowed with warning"} ` +
          `${input.kind} response for ${input.route} (status: ${decision.status}, categories: ${decision.categories.join(", ") || "none"}` +
          (verdict.refusal?.reason === "content_too_large"
            ? `; body ${input.body.length} characters, over the ${maxContentCharacters}-character limit from halalAI.runtimeScanMaxCharacters`
            : "") +
          (decision.matchedSnippets.length > 0 ? `, matched: ${describeMatchedSnippets(decision.matchedSnippets)}` : "") +
          ").",
        );
      }
      return verdict;
    },
  };
}

const scannersByRoot = new Map<string, HalalResponseScanner>();

/** One scanner per app root; the server keeps it for the process lifetime. */
export function getHalalResponseScanner(appRoot: string): HalalResponseScanner {
  const existing = scannersByRoot.get(appRoot);
  if (existing) {
    return existing;
  }
  const created = createHalalResponseScanner({ appRoot });
  scannersByRoot.set(appRoot, created);
  return created;
}
