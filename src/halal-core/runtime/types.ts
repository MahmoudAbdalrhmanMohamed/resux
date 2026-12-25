import type { HalalCheckResult } from "../status.js";
import type { ResuxHalalPolicy } from "../config.js";

export type HalalRuntimeContentKind =
  | "dynamic_page"
  | "advertisement"
  | "api_response"
  | "user_content";

export interface HalalRuntimeContent {
  id?: string;
  kind: HalalRuntimeContentKind;
  route?: string;
  title?: string;
  text?: string;
  url?: string;
  advertiser?: string;
  payload?: unknown;
  metadata?: Record<string, unknown>;
}

export interface HalalRuntimeAiOptions {
  enabled?: boolean;
  endpoint?: string;
  apiKey?: string;
  model?: string;
  requireForAds?: boolean;
  requireForDynamicContent?: boolean;
}

export interface HalalRuntimeGuardOptions {
  policy?: ResuxHalalPolicy;
  strict?: boolean;
  ai?: HalalRuntimeAiOptions;
  reviewSecret?: string;
  reviewedDecisions?: SignedHalalRuntimeDecision[];
  maxContentCharacters?: number;
  /**
   * The length of the body the caller is scanning, when the limit is meant to count the body rather than the whole
   * serialization. The serialization also carries the kind, route, id and title - fixed overhead the project cannot see
   * or control - so charging it to the limit made a 200-character limit refuse a 21-character body.
   */
  bodyCharacters?: number;
  /**
   * The app root, when the caller knows it. A rendered body carries absolute paths - a source map's sources, a manifest
   * field, an error message quoting a file - and a project root named at random has already matched a rule through one
   * of them. The same blanking the source and built-output passes apply is applied here, where the body is scanned.
   */
  appRoot?: string;
}

export type HalalRuntimeDecisionSource =
  | "local_rules"
  | "local_and_ai"
  | "reviewed_memory";

export interface HalalRuntimeDecision extends HalalCheckResult {
  allowed: boolean;
  contentKind: HalalRuntimeContentKind;
  fingerprint: string;
  source: HalalRuntimeDecisionSource;
}

export interface HalalRuntimeReviewDecision {
  version: 1;
  fingerprint: string;
  status: "allowed" | "warning" | "review_required" | "blocked";
  categories: string[];
  reason: string;
  reviewerId: string;
  createdAt: string;
  expiresAt?: string;
}

export interface SignedHalalRuntimeDecision extends HalalRuntimeReviewDecision {
  signature: string;
}

export interface HalalRuntimeReviewInput {
  status: HalalRuntimeReviewDecision["status"];
  categories?: string[];
  reason: string;
  reviewerId: string;
  expiresAt?: string;
}
