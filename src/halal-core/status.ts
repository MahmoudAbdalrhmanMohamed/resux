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
