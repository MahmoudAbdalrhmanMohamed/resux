import path from "node:path";
import { scanContentFiles, type ScanResult } from "./scanContent.js";
import type { ResuxHalalPolicy } from "../config.js";
import { withoutFrameworkOwnLiterals } from "./frameworkOwnLines.js";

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

// Nitro writes every bundled asset into the server file with a content-hash ETag: the file size in hex, a dash
// and the 27-character base64 SHA-1 of the file (`"etag":"\"790-njNj...\"","mtime":"..."`). The hash is a machine
// value, not text anyone wrote, and it changes whenever the asset changes. Any four letters appear in some hash
// now and then (about 2 in 100,000 per ETag for a four-letter term, case ignored), so a clean build could fail on
// one. Only this exact shape is blanked: hex size, dash, 27 base64 characters, then the mtime field Nitro writes
// right after it. Text that does not have that whole shape is scanned as before.
const ASSET_ETAG = /"etag":[ \t]*"\\"[0-9a-f]{1,12}-[A-Za-z0-9+/]{27}\\"",\s*"mtime":/g;

export function withoutAssetEtags(text: string): string {
  return text.includes('"etag"') ? text.replace(ASSET_ETAG, '"etag":"[etag]","mtime":') : text;
}

/**
 * Scans the final built output (`.output`, client and server chunks). This is the
 * catch-all pass: it sees exactly what ships, including the used part of
 * node_modules, which the source scan deliberately skips. Returns the same
 * ScanResult shape as the source scan; the file labels start with `.output/`.
 *
 * A serverless target bundles the framework itself, including its own Halal rule
 * dictionaries, into the server file, minified. Literals that sit in a run identical to
 * a run of literals in Resux's own published code are left out so the framework does
 * not fail its own scan. Everything else is scanned, so project code and every other
 * dependency still count, and so does a dictionary entry that was changed or added.
 */
export function scanBuiltOutput(appRoot: string): ScanResult[] {
  return scanContentFiles(
    path.join(appRoot, ".output"),
    appRoot,
    new Set(),
    undefined,
    undefined,
    undefined,
    // Source maps are debugging copies of sources, not code that runs; they repeat every bundled file's source.
    (text, relativePath) => (relativePath.endsWith(".map") ? null : withoutFrameworkOwnLiterals(withoutAssetEtags(text))),
  );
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
