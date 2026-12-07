import path from "node:path";
import { defineResuxModule, type ResuxModuleContext } from "../runtime/index.js";
import {
  contributeRobotsGroups,
  hasRobotsWriter,
  readRobotsGroups,
} from "../seo/robots-registry.js";
import { buildRobotsTxt } from "../seo/sitemap.js";
import { mkdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { isAiCrawlerPolicy, resolveAiCrawlerGroups, robotsBypassAgents, type AiCrawlerPolicy } from "./crawlers.js";
import { formatAiDeliveryReport, scanAiDelivery } from "./delivery.js";

export { AI_CRAWLERS, resolveAiCrawlerGroups, type AiCrawlerPolicy } from "./crawlers.js";
export { analyzeHtml, formatAiDeliveryReport, scanAiDelivery, type AiDeliveryReport, type AiDeliveryRow } from "./delivery.js";

export interface ResuxGeoModuleOptions {
  /** `open` (default) writes no crawler groups. `search-only` allows answer-time crawlers and blocks training ones. `closed` blocks all of them. */
  aiCrawlers?: AiCrawlerPolicy;
  /** Print the delivery table after the build. Defaults to true. */
  deliveryReport?: boolean;
}

export default /* @__PURE__ */ defineResuxModule<ResuxGeoModuleOptions>({
  meta: { configKey: "geo" },
  defaults: {
    aiCrawlers: "open" as AiCrawlerPolicy,
    deliveryReport: true,
  },
  setup(options, resux: ResuxModuleContext) {
    const policy = options.aiCrawlers ?? "open";
    if (!isAiCrawlerPolicy(policy)) {
      throw new Error(`[resux:geo] aiCrawlers must be "open", "search-only" or "closed", got ${JSON.stringify(policy)}.`);
    }
    const groups = resolveAiCrawlerGroups(policy);
    // Contribute at setup: the writer reads the registry when the routes resolve, after every module has set up.
    contributeRobotsGroups(resux.buildDir, "resux:geo", groups);

    if (groups.length > 0) {
      // robots.txt has one owner, resux:seo. Without it (or with its robots file switched off) this module writes the
      // file itself, from the same builder, so the policy is never silently dropped.
      resux.hook("pages:resolved", async () => {
        if (hasRobotsWriter(resux.buildDir)) {
          return;
        }
        const publicDir = path.join(resux.buildDir, "public");
        mkdirSync(publicDir, { recursive: true });
        await writeFile(
          path.join(publicDir, "robots.txt"),
          buildRobotsTxt({ siteUrl: "", sitemap: false, groups: readRobotsGroups(resux.buildDir) }),
          "utf8",
        );
      });
    }

    if (options.deliveryReport !== false) {
      resux.hook("build:finished", async (payload) => {
        const { appRoot } = payload as { appRoot: string };
        console.log(formatAiDeliveryReport(await scanAiDelivery(path.join(appRoot, ".output", "public")), robotsBypassAgents(policy)));
      });
    }
  },
});
