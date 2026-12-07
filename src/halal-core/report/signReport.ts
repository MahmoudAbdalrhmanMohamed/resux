import type { HalalCheckResult } from "../status.js";
import { createIntegritySignature } from "../crypto/integrity.js";

const REPORT_SIGNING_ENV = "RESUX_HALAL_REPORT_SIGNING_SECRET";
const MIN_REPORT_SIGNING_SECRET_LENGTH = 32;

/**
 * Why the report signing secret cannot be used, or undefined when it can. The signer
 * throws this as an uncaught error from inside createIntegritySignature, which reaches a
 * developer as a stack trace; the build guard asks this first so the message names the
 * variable, says what is wrong with it, and says what to set.
 */
export function describeReportSigningSecretProblem(secret?: string): string | undefined {
  if (secret === undefined || secret === "") {
    // No secret at all is a policy decision made by the caller, not a problem here.
    return undefined;
  }
  if (secret.length < MIN_REPORT_SIGNING_SECRET_LENGTH) {
    return `${REPORT_SIGNING_ENV} is set but too short (${secret.length} characters); it needs at least ${MIN_REPORT_SIGNING_SECRET_LENGTH} characters.`;
  }
  return undefined;
}

export function generateReportSignature(
  report: Omit<HalalCheckResult, "signature">,
  secret?: string,
): string {
  return createIntegritySignature(report, {
    envName: REPORT_SIGNING_ENV,
    secret,
    requireSecret: true,
  });
}

export function generateReportChecksum(
  report: Omit<HalalCheckResult, "signature">,
): string {
  return createIntegritySignature(report, {
    envName: REPORT_SIGNING_ENV,
    secret: "",
    requireSecret: false,
  });
}
