import { classifyRuntimeContentWithAi } from "../ai/classifyRuntimeContent.js";
import { evaluateRules } from "../rules/defaultBlockedRules.js";
import { scanDomains } from "../scanner/scanDomains.js";
import { blankGeneratedRuns } from "../scanner/neutralizeBlobs.js";
import type { HalalCheckResult, HalalGuardStatus } from "../status.js";
import { withoutAssetEtags, withoutBuildRootPath, withoutGeneratedNames } from "./generatedShapes.js";
import { buildRootSpellings } from "./buildRoots.js";
import {
  createRuntimeContentFingerprint,
  findReviewedRuntimeDecision,
} from "./reviewedMemory.js";
import {
  prepareRuntimeContent,
  serializeRuntimeContentCanonical,
  type RuntimeContentInspectionIssue,
} from "./serializeRuntimeContent.js";
import type {
  HalalRuntimeContent,
  HalalRuntimeDecision,
  HalalRuntimeGuardOptions,
} from "./types.js";

const STATUS_RANK: Record<HalalGuardStatus, number> = {
  allowed: 0,
  warning: 1,
  review_required: 2,
  blocked: 3,
};

const RISK_RANK: Record<HalalCheckResult["riskLevel"], number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
};

export class HalalRuntimeBlockedError extends Error {
  readonly decision: HalalRuntimeDecision;

  constructor(decision: HalalRuntimeDecision) {
    super(decision.reasons[0] || "Runtime content was rejected by the halal guard.");
    this.name = "HalalRuntimeBlockedError";
    this.decision = decision;
  }
}

export function createHalalRuntimeGuard(options: HalalRuntimeGuardOptions = {}) {
  return {
    check(content: HalalRuntimeContent): Promise<HalalRuntimeDecision> {
      return evaluateHalalRuntimeContent(content, options);
    },

    checkDynamicPage(content: Omit<HalalRuntimeContent, "kind">): Promise<HalalRuntimeDecision> {
      return evaluateHalalRuntimeContent({ ...content, kind: "dynamic_page" }, options);
    },

    checkAd(content: Omit<HalalRuntimeContent, "kind">): Promise<HalalRuntimeDecision> {
      return evaluateHalalRuntimeContent({ ...content, kind: "advertisement" }, options);
    },

    async assertAllowed(content: HalalRuntimeContent): Promise<HalalRuntimeDecision> {
      const decision = await evaluateHalalRuntimeContent(content, options);
      if (!decision.allowed) {
        throw new HalalRuntimeBlockedError(decision);
      }
      return decision;
    },

    async filterAds<T extends Omit<HalalRuntimeContent, "kind">>(ads: readonly T[]) {
      const checked = await Promise.all(ads.map(async (ad) => ({
        ad,
        decision: await evaluateHalalRuntimeContent({ ...ad, kind: "advertisement" }, options),
      })));
      return {
        allowed: checked.filter((entry) => entry.decision.allowed).map((entry) => entry.ad),
        rejected: checked.filter((entry) => !entry.decision.allowed),
      };
    },
  };
}

export async function evaluateHalalRuntimeContent(
  content: HalalRuntimeContent,
  options: HalalRuntimeGuardOptions = {},
): Promise<HalalRuntimeDecision> {
  // The limit counts the response body, because that is the only part a project can measure or control. The
  // serialization also carries the kind, route, id and title: fixed overhead of about 180 characters, which used to be
  // charged to the limit - a documented 200-character limit refused a 21-character body, and the refusal read "body 21
  // characters, over the 200-character limit". The budget given to the serializer covers that overhead, so the wrapper
  // is always scanned in full and only a body over the limit is refused.
  const configuredLimit = options.maxContentCharacters;
  const overhead = typeof configuredLimit === "number" && Number.isFinite(configuredLimit)
    ? serializeRuntimeContentCanonical({ ...content, text: "", payload: undefined, url: undefined }).length
    : 0;
  const serialized = prepareRuntimeContent(content, typeof configuredLimit === "number" ? configuredLimit + overhead : configuredLimit);
  if (typeof configuredLimit === "number" && typeof options.bodyCharacters === "number") {
    // Measured on the body, in the units the project set: the canonical length would drift with quoting and escaping.
    serialized.truncated = options.bodyCharacters > configuredLimit;
    serialized.maxCharacters = configuredLimit;
  }
  // A response carries the hashes the build gave its assets - chunk names, ETag values, the build id - and their
  // letters are not words anyone wrote. The built-output pass already blanks exactly these shapes for the same reason;
  // without it a module hash whose letters spell a short rule term refuses a clean page. Only generated shapes are
  // blanked, in place and at the same length, so every other byte is matched as before.
  // These are text functions and nothing else; they live in runtime/generatedShapes.ts precisely so this module can
  // import them without loading the built-output scanner, which imports typescript at module scope.
  serialized.localText = withoutGeneratedNames(withoutAssetEtags(serialized.localText));
  serialized.localText = blankGeneratedRuns(serialized.localText);
  // The build's own absolute paths are machine values here for the same reason they are in the source and built-output
  // passes, and this pass is the one a rendered page goes through: a project root named at random has already refused a
  // clean page at request time, and the fix that closes that class belongs in every pass that reads a body.
  // Every spelling of the root, not the one the caller holds: a root reached through a link is two strings for one
  // directory, and a body that carries the other one is the same machine value. See buildRootSpellings.
  serialized.localText = withoutBuildRootPath(serialized.localText, ...buildRootSpellings(options.appRoot));
  const fingerprint = createRuntimeContentFingerprint(content);
  const file = `runtime:${content.kind}:${content.id || content.route || "anonymous"}`;
  const scannedResult = evaluateRules({
    routes: content.route ? [content.route] : [],
    pages: content.kind === "dynamic_page" && content.route ? [content.route] : [],
    components: [],
    metadata: {
      title: content.title,
      description: content.advertiser
        ? `Advertiser: ${content.advertiser}`
        : `${content.kind} runtime content`,
    },
    envNames: [],
    dependencies: {},
    i18nWords: [],
    contentTexts: [{ file, text: serialized.localText }],
    endpoints: scanDomains([{ file, text: serialized.localText }]),
  }, options.policy ?? {});

  let localResult = scannedResult;
  if (serialized.truncated) {
    localResult = mergeResults(
      localResult,
      truncatedContentResult(file, serialized.maxCharacters),
    );
  }
  if (serialized.inspectionIssues.length > 0) {
    localResult = mergeResults(
      localResult,
      uninspectableContentResult(file, serialized.inspectionIssues),
    );
  }

  const reviewed = findReviewedRuntimeDecision(
    content,
    options.reviewedDecisions,
    options.reviewSecret,
  );
  if (reviewed) {
    const reviewedResult = decisionFromReviewedMemory(content, fingerprint, reviewed, options.strict === true);
    if (STATUS_RANK[reviewedResult.status] >= STATUS_RANK[localResult.status]
      || STATUS_RANK[localResult.status] <= STATUS_RANK.warning) {
      return reviewedResult;
    }
  }

  if (localResult.status === "blocked") {
    return finalizeDecision(content, fingerprint, localResult, "local_rules", options.strict === true);
  }

  const aiResult = await classifyRuntimeContentWithAi(
    content,
    serialized.aiText,
    localResult,
    options.ai,
  );
  const requiresAi = content.kind === "advertisement"
    ? options.ai?.requireForAds !== false
    : options.ai?.requireForDynamicContent === true;

  if (!aiResult && requiresAi) {
    const unverified = mergeResults(localResult, {
      status: "review_required",
      riskLevel: "medium",
      categories: [content.kind === "advertisement" ? "unverified_ad" : "unverified_dynamic_content"],
      confidence: 0,
      reasons: ["Required runtime AI verification is not configured or unavailable."],
      matchedFiles: [file],
      matchedSnippets: [],
      recommendedAction: "Do not render this content until AI verification or signed human review is available.",
    });
    return finalizeDecision(content, fingerprint, unverified, "local_rules", options.strict === true);
  }

  const result = aiResult ? mergeResults(localResult, aiResult) : localResult;
  return finalizeDecision(
    content,
    fingerprint,
    result,
    aiResult ? "local_and_ai" : "local_rules",
    options.strict === true,
  );
}

function truncatedContentResult(file: string, maxCharacters: number): HalalCheckResult {
  return {
    status: "review_required",
    riskLevel: "medium",
    categories: ["runtime_content_truncated"],
    confidence: 1,
    reasons: [
      `Runtime content exceeded the ${maxCharacters}-character scan limit and was not fully inspected.`,
    ],
    matchedFiles: [file],
    matchedSnippets: [],
    recommendedAction: "Increase maxContentCharacters or complete a manual review before rendering.",
  };
}

function uninspectableContentResult(
  file: string,
  issues: readonly RuntimeContentInspectionIssue[],
): HalalCheckResult {
  const issueDescriptions = issues.map((issue) => {
    if (issue === "max_depth") return "maximum serialization depth was reached";
    if (issue === "unreadable_property") return "one or more properties could not be read";
    return "one or more objects could not be inspected";
  });

  return {
    status: "review_required",
    riskLevel: "high",
    categories: ["runtime_content_uninspectable"],
    confidence: 1,
    reasons: [
      `Runtime content could not be fully inspected: ${uniqueStrings(issueDescriptions).join("; ")}.`,
    ],
    matchedFiles: [file],
    matchedSnippets: [],
    recommendedAction: "Normalize runtime content to plain inspectable data or complete a manual review before rendering.",
  };
}

function decisionFromReviewedMemory(
  content: HalalRuntimeContent,
  fingerprint: string,
  reviewed: NonNullable<HalalRuntimeGuardOptions["reviewedDecisions"]>[number],
  strict: boolean,
): HalalRuntimeDecision {
  const result: HalalCheckResult = {
    status: reviewed.status,
    riskLevel: reviewed.status === "blocked"
      ? "high"
      : reviewed.status === "review_required"
      ? "medium"
      : reviewed.status === "warning"
      ? "medium"
      : "low",
    categories: reviewed.categories,
    confidence: 1,
    reasons: [`Signed review by ${reviewed.reviewerId}: ${reviewed.reason}`],
    matchedFiles: [],
    matchedSnippets: [],
    recommendedAction: reviewed.status === "allowed"
      ? "Render the exact reviewed content."
      : "Follow the signed runtime review decision.",
  };
  return finalizeDecision(content, fingerprint, result, "reviewed_memory", strict);
}

function finalizeDecision(
  content: HalalRuntimeContent,
  fingerprint: string,
  result: HalalCheckResult,
  source: HalalRuntimeDecision["source"],
  strict: boolean,
): HalalRuntimeDecision {
  return {
    ...result,
    contentKind: content.kind,
    fingerprint,
    source,
    allowed: result.status === "allowed" || (result.status === "warning" && !strict),
  };
}

function mergeResults(left: HalalCheckResult, right: HalalCheckResult): HalalCheckResult {
  const leftRank = STATUS_RANK[left.status];
  const rightRank = STATUS_RANK[right.status];
  const dominant = rightRank > leftRank ? right : left;
  const riskLevel = RISK_RANK[right.riskLevel] > RISK_RANK[left.riskLevel]
    ? right.riskLevel
    : left.riskLevel;
  const confidence = leftRank === rightRank
    ? Math.max(left.confidence, right.confidence)
    : dominant.confidence;

  return {
    status: dominant.status,
    riskLevel,
    categories: uniqueStrings([...left.categories, ...right.categories]),
    confidence,
    reasons: uniqueStrings([...left.reasons, ...right.reasons]),
    matchedFiles: uniqueStrings([...left.matchedFiles, ...right.matchedFiles]),
    matchedSnippets: uniqueStrings([...left.matchedSnippets, ...right.matchedSnippets]),
    recommendedAction: dominant.recommendedAction,
  };
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
