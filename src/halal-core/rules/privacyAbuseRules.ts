import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const PRIVACY_ABUSE_PATTERNS = [
  wordBounded(/spyware/i),
  wordBounded(/unauthorized[\s_-]?tracking/i),
  wordBounded(/location[\s_-]?tracking/i),
  wordBounded(/contact[\s_-]?scraping/i),
  wordBounded(/data[\s_-]?broker/i),
  wordBounded(/hidden[\s_-]?telemetry/i),
  wordBounded(/unauthorized[\s_-]?face[\s_-]?recognition/i),
  wordBounded(/biometric[\s_-]?collection/i),
  wordBounded(/surveillance[\s_-]?system/i)
];

export function checkPrivacyAbuse(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of PRIVACY_ABUSE_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
