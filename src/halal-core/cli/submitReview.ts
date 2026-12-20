import { createReviewRequest } from "../review/createReviewRequest.js";
import { i18nMessageSourcesFromConfig, loadProjectPolicy } from "../config.js";
import path from "node:path";

export async function runHalalSubmitReview(appRoot: string, outDir: string): Promise<string> {
  let mainConfig: Record<string, any> = {};
  const policy = await loadProjectPolicy(appRoot, { captureMainConfig: (config) => { mainConfig = config; } });
  const requestPath = createReviewRequest(appRoot, policy, outDir, i18nMessageSourcesFromConfig(mainConfig));

  console.log(`\x1b[32m[resux-halal-core] Prepared compliance review request bundle at:\x1b[0m`);
  console.log(`  ${requestPath}`);
  console.log(`\nPlease submit this file to your organization's compliance authority.`);
  console.log("Upon approval, you will receive a signed halal-review-approval.json file to place in the project root.");

  return requestPath;
}
