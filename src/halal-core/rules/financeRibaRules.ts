import { boundedStem, wordBounded } from "./wordBoundary.js";

// Every plain pattern is a word of its own: a name is not content (see wordBounded).
export const RIBA_PATTERNS = [
  wordBounded(/payday[\s_-]?loan/i),
  wordBounded(/usury/i),
  wordBounded(/loan[\s_-]?shark/i),
  wordBounded(/predatory[\s_-]?loan/i),
  wordBounded(/interest[\s_-]?bearing[\s_-]?debt/i),
  boundedStem("riba", { suffixes: ["loans?", "finance", "lending", "banking", "interest", "mortgages?", "credit", "calculator"] }),
  wordBounded(/interest-based lending/i),
  wordBounded(/high-interest loans/i)
];

export function checkRiba(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of RIBA_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
