import type { HalalCheckResult } from "../status.js";
import {
  isAuthenticatedIntegritySignature,
  verifyIntegritySignature,
} from "../crypto/integrity.js";

const REPORT_SIGNING_ENV = "RESUX_HALAL_REPORT_SIGNING_SECRET";
const REPORT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;

const REPORT_STATUSES = ["allowed", "warning", "review_required", "blocked"] as const;

/**
 * A report's verdict, normalised, or undefined when it is not one of the statuses this framework writes. An
 * editor can spell a verdict "Blocked" or " blocked " and recompute the checksum, so a guard that reads the
 * verdict must not compare the raw string: it has to normalise it, and refuse a verdict it does not know rather
 * than treating an unknown one as allowed.
 */
export function normalizeReportStatus(raw: unknown): string | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  const status = raw.trim().toLowerCase();
  return (REPORT_STATUSES as readonly string[]).includes(status) ? status : undefined;
}

function describeRawStatus(raw: unknown): string {
  if (Array.isArray(raw)) {
    return "an array";
  }
  if (raw === null) {
    return "null";
  }
  return `${typeof raw} ${JSON.stringify(raw)}`;
}

export interface ReportVerificationOptions {
  secret?: string;
  requireAuthenticated?: boolean;
  now?: number;
}

export function verifyReportSignature(
  report: HalalCheckResult,
  options: ReportVerificationOptions = {},
): boolean {
  if (!report || typeof report !== "object" || !report.signature) {
    return false;
  }

  const { signature, ...rest } = report;
  return verifyIntegritySignature(rest, signature, {
    envName: REPORT_SIGNING_ENV,
    secret: options.secret,
    requireSecret: options.requireAuthenticated === true,
  });
}

export function isReportValid(
  report: HalalCheckResult,
  options: ReportVerificationOptions = {},
): { valid: boolean; reason?: string } {
  if (!report || typeof report !== "object") {
    return { valid: false, reason: "No report provided." };
  }

  if (!verifyReportSignature(report, options)) {
    return { valid: false, reason: "Report integrity check is invalid or the report has been modified." };
  }

  if (options.requireAuthenticated === true && !isAuthenticatedIntegritySignature(report.signature)) {
    return { valid: false, reason: "Report requires an authenticated HMAC signature." };
  }

  const status = normalizeReportStatus(report.status);
  if (!status) {
    return {
      valid: false,
      reason: `Report status is unrecognised: ${describeRawStatus(report.status)}. A report this framework writes carries one of ${REPORT_STATUSES.join(", ")}.`,
    };
  }

  if (status === "blocked") {
    const reasons = Array.isArray(report.reasons) ? report.reasons.map(String).join(", ") : "";
    return { valid: false, reason: `Project is blocked${reasons ? `: ${reasons}` : ""}` };
  }

  if (typeof report.createdDate !== "string" || !report.createdDate.trim()) {
    return { valid: false, reason: "Report creation date is missing." };
  }

  const createdAt = Date.parse(report.createdDate);
  if (!Number.isFinite(createdAt)) {
    return { valid: false, reason: "Report creation date is invalid." };
  }

  const now = options.now ?? Date.now();
  if (createdAt > now + MAX_CLOCK_SKEW_MS) {
    return { valid: false, reason: "Report creation date is unexpectedly in the future." };
  }
  if (now - createdAt > REPORT_MAX_AGE_MS) {
    return { valid: false, reason: "Report has expired (must be re-generated within 30 days)." };
  }

  return { valid: true };
}
