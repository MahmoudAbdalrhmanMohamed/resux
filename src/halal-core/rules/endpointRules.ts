import { matchBlockedDomain } from "./blockedDomains.js";

const BLOCKED_DOMAIN_LABELS = {
  gambling: "gambling",
  adultContent: "adult",
  security: "scam",
} as const;

export const BLOCKED_ENDPOINTS = [
  /api\.casino/i,
  /betting[\s_-]?gateway/i,
  /phish[\s_-]?collector/i,
  /keylogger[\s_-]?receiver/i,
  /vape[\s_-]?supplier/i,
  /adult[\s_-]?escort[\s_-]?api/i,
  /darknet[\s_-]?market/i,
  /illegal[\s_-]?drugs[\s_-]?portal/i,
];

export function checkEndpoints(endpoints: string[]): Array<{
  endpoint: string;
  category: string;
  reason: string;
}> {
  const violations: Array<{ endpoint: string; category: string; reason: string }> = [];

  for (const endpoint of endpoints) {
    const domainHit = matchBlockedDomain(endpoint);
    if (domainHit) {
      violations.push({
        endpoint,
        category: domainHit.category,
        reason: `Domain is on the bundled ${BLOCKED_DOMAIN_LABELS[domainHit.category]} blocklist: ${domainHit.domain}`
      });
      continue;
    }
    for (const pattern of BLOCKED_ENDPOINTS) {
      if (pattern.test(endpoint)) {
        violations.push({
          endpoint,
          category: "endpoint_risk",
          reason: `Endpoint matches prohibited pattern: ${pattern.toString()}`
        });
      }
    }
  }

  return violations;
}
