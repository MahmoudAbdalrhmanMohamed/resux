import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";

// Owner decision: a project may declare that a named DATA file (a country or
// city list, a product catalogue) is data and not content, so the keyword scan
// skips it. The entry is bound to the file's exact bytes by a SHA-256 hash. If
// the file changes by one byte the entry stops applying and the file is scanned
// again. Only .json and .csv files can be listed: code, markup and text files
// are always scanned. Every applied entry is listed in the Halal report.

export const DATA_ALLOWLIST_FILE = "resux.halal-allow.json";
export const ALLOWED_DATA_EXTENSIONS = new Set([".json", ".csv"]);
const MAX_ALLOWED_BYTES = 20_000_000;
const MAX_ENTRIES = 50;

export interface DataAllowEntry {
  path: string;
  sha256: string;
  reason: string;
}

export interface DataAllowOutcome {
  /** Entries that matched the file bytes and were skipped by the scan. */
  applied: Array<{ path: string; sha256: string; reason: string }>;
  /** Entries that were not applied, with the reason. The file is scanned normally. */
  rejected: Array<{ path: string; reason: string }>;
}

export function normalizeAllowPath(value: string): string {
  let normalized = value.replaceAll("\\", "/");
  normalized = path.posix.normalize(normalized);
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  return normalized;
}

export function loadDataAllowlist(appRoot: string): { entries: Map<string, DataAllowEntry>; rejected: DataAllowOutcome["rejected"]; valid: boolean } {
  const entries = new Map<string, DataAllowEntry>();
  const rejected: DataAllowOutcome["rejected"] = [];
  const file = path.join(appRoot, DATA_ALLOWLIST_FILE);
  if (!existsSync(file)) {
    return { entries, rejected, valid: false };
  }
  let parsed: any;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    rejected.push({ path: DATA_ALLOWLIST_FILE, reason: "The allowlist file is not valid JSON. No entry was applied." });
    return { entries, rejected, valid: false };
  }
  const list = Array.isArray(parsed?.files) ? parsed.files : null;
  if (!list) {
    rejected.push({ path: DATA_ALLOWLIST_FILE, reason: 'The allowlist file needs a "files" array. No entry was applied.' });
    return { entries, rejected, valid: false };
  }
  for (const [index, raw] of list.slice(0, MAX_ENTRIES).entries()) {
    const rawPath = typeof raw?.path === "string" ? raw.path.trim() : "";
    const hasParent = rawPath.replaceAll("\\", "/").split("/").includes("..");
    const entryPath = rawPath && !hasParent ? normalizeAllowPath(rawPath) : rawPath;
    const sha256 = typeof raw?.sha256 === "string" ? raw.sha256.trim().toLowerCase() : "";
    const reason = typeof raw?.reason === "string" ? raw.reason.trim() : "";
    const label = entryPath || `entry ${index + 1}`;
    if (!entryPath || path.isAbsolute(entryPath) || entryPath.split("/").includes("..") || entryPath.includes("*") || entryPath.includes("?")) {
      rejected.push({ path: label, reason: "The path must be one relative file path inside the project, with no .. and no wildcards." });
    } else if (!ALLOWED_DATA_EXTENSIONS.has(path.extname(entryPath).toLowerCase())) {
      rejected.push({ path: label, reason: "Only .json and .csv data files can be allowed. Code, markup and text files are always scanned." });
    } else if (!/^[0-9a-f]{64}$/.test(sha256)) {
      rejected.push({ path: label, reason: "The sha256 must be the 64-character hex hash of the file." });
    } else if (reason.length < 10) {
      rejected.push({ path: label, reason: "A reason of at least 10 characters is required. It is shown in the Halal report." });
    } else {
      entries.set(entryPath, { path: entryPath, sha256, reason });
    }
  }
  if (list.length > MAX_ENTRIES) {
    rejected.push({ path: DATA_ALLOWLIST_FILE, reason: `Only the first ${MAX_ENTRIES} entries are read.` });
  }
  return { entries, rejected, valid: true };
}

/** True when the file at relativePath matches an entry byte for byte. Records the outcome. */
export function isAllowedDataFile(
  fullPath: string,
  relativePath: string,
  size: number,
  entries: Map<string, DataAllowEntry>,
  outcome: DataAllowOutcome,
): boolean {
  const entry = entries.get(relativePath);
  if (!entry) {
    return false;
  }
  if (size > MAX_ALLOWED_BYTES) {
    outcome.rejected.push({ path: relativePath, reason: "The file is too large to be allowed. It is scanned." });
    return false;
  }
  let bytes: Buffer;
  try {
    if (lstatSync(fullPath).isSymbolicLink()) return false;
    bytes = readFileSync(fullPath);
  } catch {
    return false;
  }
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== entry.sha256) {
    outcome.rejected.push({
      path: relativePath,
      reason: "The file changed since the hash was recorded, so the entry no longer applies and the file is scanned.",
    });
    return false;
  }
  outcome.applied.push({ path: relativePath, sha256: actual, reason: entry.reason });
  return true;
}
