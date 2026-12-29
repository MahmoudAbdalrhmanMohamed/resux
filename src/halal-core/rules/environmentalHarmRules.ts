import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const ENVIRONMENTAL_HARM_PATTERNS = [
  wordBounded(/wildlife[\s_-]?trade/i),
  wordBounded(/ivory[\s_-]?sales/i),
  wordBounded(/animal[\s_-]?cruelty/i),
  wordBounded(/illegal[\s_-]?logging/i),
  wordBounded(/toxic[\s_-]?waste[\s_-]?dumping/i)
];

export function checkEnvironmentalHarm(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of ENVIRONMENTAL_HARM_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
