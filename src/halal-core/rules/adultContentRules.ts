import { boundedStem, wordBounded } from "./wordBoundary.js";

// Every plain pattern is a word of its own: a name is not content (see wordBounded).
export const ADULT_PATTERNS = [
  wordBounded(/pornography/i),
  wordBounded(/escort[\s_-]?service/i),
  wordBounded(/prostitution/i),
  wordBounded(/adult[\s_-]?sexual/i),
  wordBounded(/onlyfans/i),
  wordBounded(/cam[\s_-]?girl/i),
  wordBounded(/naked[\s_-]?video/i),
  wordBounded(/strip[\s_-]?club/i),
  wordBounded(/hookup[\s_-]?app/i),
  wordBounded(/sexual[\s_-]?matching/i),
  boundedStem("zina", { suffixes: ["apps?", "dating", "sites?"] })
];

export function checkAdult(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of ADULT_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
