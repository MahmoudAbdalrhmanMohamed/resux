import { describe, expect, it } from "vitest";
import { matchBlockedDomain, normalizeHost, BLOCKED_DOMAINS } from "../src/halal-core/rules/blockedDomains.js";
import { checkEndpoints } from "../src/halal-core/rules/endpointRules.js";
import { scanDomains } from "../src/halal-core/scanner/scanDomains.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import type { ResuxHalalPolicy } from "../src/halal-core/config.js";

function scannedWith(endpoints: string[]) {
  return {
    routes: [], pages: [], components: [], metadata: {}, envNames: [],
    dependencies: {}, i18nWords: [], contentTexts: [], endpoints,
  };
}

describe("blocked domain list", () => {
  it("matches a listed gambling host exactly and by subdomain", () => {
    expect(matchBlockedDomain("bet365.com")).toEqual({ domain: "bet365.com", category: "gambling" });
    expect(matchBlockedDomain("sports.bet365.com")).toEqual({ domain: "bet365.com", category: "gambling" });
    expect(matchBlockedDomain("www.xvideos.com")).toEqual({ domain: "xvideos.com", category: "adultContent" });
  });

  it("does not match lookalikes without a dot boundary", () => {
    expect(matchBlockedDomain("notbet365.com")).toBeNull();
    expect(matchBlockedDomain("bet365.com.evil.example")).toBeNull();
    expect(matchBlockedDomain("essex.com")).toBeNull();
    expect(matchBlockedDomain("example.com")).toBeNull();
  });

  it("normalizes case, trailing dots and ports before matching", () => {
    expect(normalizeHost("  BET365.COM.:8443 ")).toBe("bet365.com");
    expect(matchBlockedDomain("WWW.BET365.COM.")).not.toBeNull();
  });

  it("keeps list entries unique and lower-case", () => {
    const domains = [...BLOCKED_DOMAINS.keys()];
    expect(new Set(domains).size).toBe(domains.length);
    for (const domain of domains) {
      expect(domain).toBe(domain.toLowerCase());
      expect(domain).not.toMatch(/^\.|\.$/);
    }
  });
});

describe("checkEndpoints with the domain list", () => {
  it("flags a listed domain with its content category", () => {
    expect(checkEndpoints(["bet365.com"])).toEqual([
      { endpoint: "bet365.com", category: "gambling", reason: "Domain is on the bundled gambling blocklist: bet365.com" },
    ]);
    expect(checkEndpoints(["xvideos.com"])).toEqual([
      { endpoint: "xvideos.com", category: "adultContent", reason: "Domain is on the bundled adult blocklist: xvideos.com" },
    ]);
    expect(checkEndpoints(["bitconnect.com"])).toEqual([
      { endpoint: "bitconnect.com", category: "security", reason: "Domain is on the bundled scam blocklist: bitconnect.com" },
    ]);
  });

  it("keeps the existing keyword-pattern behavior for unlisted hosts", () => {
    const hits = checkEndpoints(["api.casino.example"]);
    expect(hits).toHaveLength(1);
    expect(hits[0].category).toBe("endpoint_risk");
    expect(checkEndpoints(["cdn.example.com"])).toEqual([]);
  });

  it("reports a listed host once, not also as a pattern hit", () => {
    expect(checkEndpoints(["888casino.com"])).toHaveLength(1);
  });

  it("reaches the list through the URL scanner, including wss URLs", () => {
    const hosts = scanDomains([{ file: "pages/index.vue", text: "play at https://bet365.com/offer and wss://bitcasino.io/live plus https://example.com/docs" }]);
    const hits = checkEndpoints(hosts);
    expect(hits.map((hit) => hit.category).sort()).toEqual(["gambling", "gambling"]);
  });
});

describe("evaluateRules with the domain list", () => {
  it("blocks a project whose content links to a listed gambling domain", () => {
    const result = evaluateRules(scannedWith(["bet365.com"]), {} as ResuxHalalPolicy);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toContain("bundled gambling blocklist");
  });

  it("blocks a listed adult domain as adult content", () => {
    const result = evaluateRules(scannedWith(["xvideos.com"]), {} as ResuxHalalPolicy);
    expect(result.status).toBe("blocked");
  });

  it("honors a policy category override for a listed domain", () => {
    const result = evaluateRules(scannedWith(["bet365.com"]), {
      halalAI: { categories: { gambling: "warn" } },
    } as ResuxHalalPolicy);
    expect(result.status).toBe("warning");
  });
});
