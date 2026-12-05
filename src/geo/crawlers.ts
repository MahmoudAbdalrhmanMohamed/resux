import type { RobotsGroup } from "../seo/robots-registry.js";

/** `open` writes nothing. `search-only` allows crawlers that fetch pages to answer a user and blocks training. */
export type AiCrawlerPolicy = "open" | "search-only" | "closed";

export interface AiCrawler {
  userAgent: string;
  /** `answer`: fetches a page to cite it in a reply or search result. `training`: collects content for models. */
  purpose: "answer" | "training";
}

/**
 * The crawler tokens named in robots.txt. A token is only a name a crawler promises to obey: this list says what each
 * one is for, according to its operator's documentation, and the module writes nothing about any other agent.
 */
export const AI_CRAWLERS: readonly AiCrawler[] = [
  { userAgent: "OAI-SearchBot", purpose: "answer" },
  { userAgent: "ChatGPT-User", purpose: "answer" },
  { userAgent: "PerplexityBot", purpose: "answer" },
  { userAgent: "GPTBot", purpose: "training" },
  { userAgent: "ClaudeBot", purpose: "training" },
  { userAgent: "Google-Extended", purpose: "training" },
  { userAgent: "Applebot-Extended", purpose: "training" },
  { userAgent: "CCBot", purpose: "training" },
  { userAgent: "Bytespider", purpose: "training" },
  { userAgent: "meta-externalagent", purpose: "training" },
  { userAgent: "Amazonbot", purpose: "training" },
];

export function isAiCrawlerPolicy(value: unknown): value is AiCrawlerPolicy {
  return value === "open" || value === "search-only" || value === "closed";
}

/** The robots groups for a policy. `open` returns none, so an app that adds the module changes no byte of robots.txt. */
export function resolveAiCrawlerGroups(policy: AiCrawlerPolicy): RobotsGroup[] {
  if (policy === "open") {
    return [];
  }
  return AI_CRAWLERS.map((crawler) =>
    policy === "search-only" && crawler.purpose === "answer"
      ? { userAgent: crawler.userAgent, allow: ["/"] }
      : { userAgent: crawler.userAgent, disallow: ["/"] },
  );
}
