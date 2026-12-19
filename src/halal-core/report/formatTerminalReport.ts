import path from "node:path";
import { ALLOWED_DATA_EXTENSIONS, DATA_ALLOWLIST_FILE } from "../scanner/dataAllowlist.js";
import type { HalalCheckResult } from "../status.js";

export function formatTerminalReport(report: HalalCheckResult): string {
  const lines: string[] = [];

  if (report.status === "blocked") {
    lines.push("\x1b[31m\x1b[1mResux Halal Core blocked this project.\x1b[0m\n");
  } else if (report.status === "review_required") {
    lines.push("\x1b[33m\x1b[1mResux Halal Core review required for this project.\x1b[0m\n");
  } else if (report.status === "warning") {
    lines.push("\x1b[33mResux Halal Core warning issue.\x1b[0m\n");
  } else {
    lines.push("\x1b[32mResux Halal Core checks passed successfully.\x1b[0m\n");
  }

  lines.push(`Status: ${report.status}`);
  lines.push(`Risk Level: ${report.riskLevel}`);
  lines.push(`Category: ${report.categories.join(", ") || "none"}`);
  lines.push(`Confidence: ${(report.confidence * 100).toFixed(0)}%`);
  
  if (report.matchedFiles.length > 0) {
    lines.push("\nDetected:");
    report.matchedFiles.slice(0, 10).forEach(file => {
      lines.push(`- ${file}`);
    });
    if (report.matchedFiles.length > 10) {
      lines.push(`- ...and ${report.matchedFiles.length - 10} more files`);
    }
  }

  lines.push("\nReason:");
  if (report.reasons.length > 0) {
    report.reasons.forEach(r => lines.push(`- ${r}`));
  } else {
    lines.push("No policy infractions triggered.");
  }

  lines.push("\nAction:");
  lines.push(report.recommendedAction);
  if (report.status === "blocked" && report.matchedFiles.some(isProjectDataPath)) {
    lines.push(`For a false positive in a data-only .json or .csv file, the project owner can review ${DATA_ALLOWLIST_FILE} at the project root. Its "files" array takes entries with "path", "sha256", and "reason". The hash must match the exact file bytes; other findings still block the build.`);
  } else if (report.status === "blocked") {
    // "Block all official Resux commands" states the consequence and stops, which reads as though some command or
    // flag lifts it. Nothing does, so the report says so instead of leaving a blocked reader to try them.
    lines.push("Nothing clears a blocked finding: no flag, no configuration key, and no review approval overrides it. The review route (halal-review-approval.json) applies to review-required hits only. The way through is to change the content the finding names, then rebuild.");
  }

  return lines.join("\n");
}

function isProjectDataPath(file: string): boolean {
  return !file.includes(":") && !path.isAbsolute(file)
    && !file.startsWith(".output/") && !file.startsWith("node_modules/")
    && ALLOWED_DATA_EXTENSIONS.has(path.extname(file).toLowerCase());
}
