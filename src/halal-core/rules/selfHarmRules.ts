import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const SELF_HARM_PATTERNS = [
  wordBounded(/suicide[\s_-]?encouragement/i),
  wordBounded(/self[\s_-]?harm[\s_-]?promotion/i),
  wordBounded(/eating[\s_-]?disorder[\s_-]?promotion/i),
  wordBounded(/pro[\s_-]?ana/i),
  wordBounded(/pro[\s_-]?mia/i)
];

export function checkSelfHarm(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of SELF_HARM_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
