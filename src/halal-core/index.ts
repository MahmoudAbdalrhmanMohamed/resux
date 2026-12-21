export * from "./status.js";
export * from "./config.js";
export * from "./policy.js";
export * from "./enforce.js";
export * from "./build-output-guard.js";
export * from "./build-guards.js";
export * from "./lifecycle.js";
export * from "./runtime/index.js";
export { classifyRuntimeContentWithAi } from "./ai/classifyRuntimeContent.js";

// CLI command runners
export { runHalalCheck } from "./cli/check.js";
export { runHalalReport } from "./cli/report.js";
export { runHalalExplain } from "./cli/explain.js";
export { runHalalSubmitReview } from "./cli/submitReview.js";
export { runHalalVerifyReview } from "./cli/verifyReview.js";
export { resolveScanBuildDir } from "./scanOptions.js";
export { verifyCoreIntegrity } from "./tamper/verifyCoreIntegrity.js";

// Scanner, rules, and overlay utilities
export { scanProject } from "./scanner/scanProject.js";
export { scanBuiltOutput, withBuiltOutputReviewPolicy } from "./scanner/scanBuiltOutput.js";
export { evaluateRules } from "./rules/defaultBlockedRules.js";
export { formatBrowserOverlayScript } from "./report/formatBrowserOverlay.js";
