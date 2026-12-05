import type { RobotsGroup } from "../seo/robots-registry.js";

/** `open` writes nothing. `search-only` allows crawlers that fetch pages to answer a user and blocks training. */
export type AiCrawlerPolicy = "open" | "search-only" | "closed";

export interface AiCrawler {
  userAgent: string;
  /** `answer`: fetches a page to cite it in a reply or search result. `training`: collects content for models. */
  purpose: "answer" | "training";
  /** The operator documents that this agent may not follow robots.txt, so a rule for it changes nothing on the wire. */
  ignoresRobots?: true;
}

/**
 * The crawler tokens named in robots.txt. A token is only a name a crawler promises to obey: this list says what each
 * one is for, according to its operator's documentation, and the module writes nothing about any other agent.
 */
export const AI_CRAWLERS: readonly AiCrawler[] = [
  { userAgent: "OAI-SearchBot", purpose: "answer" },
  { userAgent: "ChatGPT-User", purpose: "answer" },
  { userAgent: "PerplexityBot", purpose: "answer" },
  // Anthropic: Claude-SearchBot indexes for search results, Claude-User fetches at a user's request; its bots honor robots.txt.
  { userAgent: "Claude-SearchBot", purpose: "answer" },
  { userAgent: "Claude-User", purpose: "answer" },
  // Perplexity: Perplexity-User fetches at a user's request and is not used for training.
  { userAgent: "Perplexity-User", purpose: "answer" },
  // Amazon: Amzn-SearchBot is for search and not for training. Amzn-User is user-initiated and "may not follow all robots.txt directives".
  { userAgent: "Amzn-SearchBot", purpose: "answer" },
  { userAgent: "Amzn-User", purpose: "answer", ignoresRobots: true },
  // Meta: Meta-ExternalFetcher fetches at a user's request and "may bypass robots.txt rules".
  { userAgent: "Meta-ExternalFetcher", purpose: "answer", ignoresRobots: true },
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

/** The agents a robots.txt rule cannot stop, by their operators' own documentation. Empty under the `open` policy. */
export function robotsBypassAgents(policy: AiCrawlerPolicy): string[] {
  if (policy === "open") {
    return [];
  }
  return AI_CRAWLERS.filter((crawler) => crawler.ignoresRobots).map((crawler) => crawler.userAgent);
}
