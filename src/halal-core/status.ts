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
  /**
   * Every path the content scan left out, and why: a `.gitignore` entry, generated output, `node_modules`, or version
   * control metadata. The skip is legitimate - a gitignored folder is not part of what ships - but it is recorded,
   * because a report that says nothing about a folder is indistinguishable from one that read it and found it clean.
   * Part of the signed report.
   */
  scanSkips?: Array<{ path: string; reason: string }>;
  /**
   * How many packages the project declares across all four manifest fields, and how many of their manifests the scan
   * could read. dependencies, devDependencies, optionalDependencies and peerDependencies all reach the dependency
   * rules, so all four are counted; the two latter fields were once left out of the scan and of this count, which made
   * a package declared only there invisible to the gate and to the report that describes it. When the count read is
   * short the gate judged the rest by name alone, and a description or keyword the rules refuse was never seen - a
   * package that is not installed reads this way, and so does a Yarn PnP install, whose packages are not under
   * node_modules. Recorded because the warning about it goes to the build log, and the artifact a person checks said
   * nothing: a report that is silent about this is indistinguishable from a clean one. Part of the signed report,
   * written only when the project declares one.
   */
  dependencyMetadata?: { declared: number; read: number };
  /**
   * Where each declared package came from, and whether this tree installs it: `dependencies`, `devDependencies`,
   * `optionalDependencies` or `peerDependencies`, and true or false. Part of the signed report, because a package that
   * matches a rule but never installs on this platform - fsevents on Linux is the example - is a finding a person has
   * to be able to see and waive rather than one they discover by reading a package.json. Written only when the
   * project declares one, so a report from a project with no dependencies does not carry an empty list.
   */
  declaredDependencies?: Array<{ name: string; field: string; installed: boolean }>;
  /**
   * The translation catalogs the scan read for the review sample, and the ones it found in `i18n/` or `locales/` and
   * did not read, with the reason. Part of the signed report: a sample with no translations and no line here reads as
   * a project that has none, and a catalog the scan found but could not parse is the one case that must never be
   * silent. Only written when the scan produced it, so a report from a built-output pass does not carry an empty one.
   */
  translationCatalogs?: {
    read: string[];
    notRead: Array<{ path: string; reason: string }>;
    /**
     * `config` when the list came from the project's own `i18n.messages`, `fallback` when the config named no sources
     * and the scan walked `i18n/` and `locales/` instead. A fallback list may not match the catalogs the app loads.
     */
    source: "config" | "fallback";
  };
  explanation?: string;
  /**
   * The report format this file was written at. Format 2 always records `requireAuthenticated`, true or false, so a
   * file at this format that carries no such field was edited after the build: the field cannot be stripped to make
   * an artifact look like one that never recorded a requirement. A report with no format is format 1, written
   * before the field existed, and keeps the behaviour it had.
   */
  reportFormat?: number;
  /**
   * Whether the build required an authenticated report (policy.halalAI.requireAuthenticated or
   * RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED at build time). It is part of the signed payload, so a start reads
   * the requirement from the artifact it serves: RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT is an operator's decision
   * about an artifact that never recorded a requirement, and it cannot excuse one that did.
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
