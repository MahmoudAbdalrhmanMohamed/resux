import path from "node:path";
import { scanContentFiles, type ScanResult } from "./scanContent.js";
import type { ResuxHalalPolicy } from "../config.js";

// Categories whose default action is "block" in source scans. Built output bundles
// library code the project does not control, and minified bundles can contain
// dictionary words (locale data, test fixtures), so output hits are always
// review-required, never an automatic block. An explicit category action in the
// project policy still wins over this downgrade.
const BUILT_OUTPUT_BLOCK_DEFAULT_CATEGORIES = [
  "ribaFinance",
  "gambling",
  "adultContent",
  "alcohol",
  "drugs",
  "security",
  "illegal_criminal",
  "cyber_abuse",
  "sexual_harm",
  "haram_business",
] as const;

/**
 * Scans the final built output (`.output`, client and server chunks). This is the
 * catch-all pass: it sees exactly what ships, including the used part of
 * node_modules, which the source scan deliberately skips. Returns the same
 * ScanResult shape as the source scan; the file labels start with `.output/`.
 */
export function scanBuiltOutput(appRoot: string): ScanResult[] {
  return scanContentFiles(path.join(appRoot, ".output"), appRoot, new Set());
}

/**
 * Policy clone for evaluating built-output hits: every block-by-default category
 * becomes review, because bundled dependency code can trip keyword rules without
 * the project doing anything wrong. Explicit category actions in the project
 * policy are preserved.
 */
export function withBuiltOutputReviewPolicy(policy: ResuxHalalPolicy): ResuxHalalPolicy {
  const categories: Record<string, "review"> = {};
  for (const key of BUILT_OUTPUT_BLOCK_DEFAULT_CATEGORIES) {
    categories[key] = "review";
  }
  return {
    ...policy,
    halalAI: {
      ...policy.halalAI,
      categories: {
        ...categories,
        ...policy.halalAI?.categories,
      },
    },
  };
}
