export type HalalGuardStatus = "allowed" | "warning" | "review_required" | "blocked";

export interface HalalCheckResult {
  status: HalalGuardStatus;
  riskLevel: "low" | "medium" | "high" | "critical";
  categories: string[];
  confidence: number;
  reasons: string[];
  matchedFiles: string[];
  matchedSnippets: string[];
  recommendedAction: string;
  /** Owner-allowed data files (see resux.halal-allow.json). Part of the signed report. */
  allowedDataFiles?: Array<{ path: string; sha256: string; reason: string }>;
  /** Allowlist entries that were not applied, with the reason. */
  allowlistNotes?: Array<{ path: string; reason: string }>;
  explanation?: string;
  /**
   * Records that the build required an authenticated report (policy.halalAI.requireAuthenticated or
   * RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED at build time). It is part of the signed payload, so a start reads
   * the requirement from the artifact it serves: RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT is an operator's decision
   * about an artifact that never recorded a requirement, and it cannot excuse one that did. An artifact written
   * before this field existed records nothing and keeps the behaviour it had.
   */
  requireAuthenticated?: boolean;
  signature?: string;
  createdDate?: string;
  secondOpinion?: {
    modelId: string;
    promptHash: string;
    verdict: "benign" | "violation" | "unsure" | "error";
    confidence: number;
    cached: boolean;
    escalated: boolean;
    failure?: string;
  };
}
