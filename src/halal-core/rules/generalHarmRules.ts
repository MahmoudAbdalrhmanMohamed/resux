import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const GENERAL_HARM_PATTERNS = [
  wordBounded(/illegal[\s_-]?activity/i),
  wordBounded(/systemic[\s_-]?abuse/i),
  wordBounded(/public[\s_-]?harm/i)
];

export function checkGeneralHarm(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of GENERAL_HARM_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
