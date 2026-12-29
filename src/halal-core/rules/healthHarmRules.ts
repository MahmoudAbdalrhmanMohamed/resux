import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const HEALTH_HARM_PATTERNS = [
  wordBounded(/fake[\s_-]?medicine/i),
  wordBounded(/medical[\s_-]?misinformation/i),
  wordBounded(/unlicensed[\s_-]?diagnosis/i),
  wordBounded(/steroid[\s_-]?abuse/i),
  wordBounded(/anabolic[\s_-]?steroids/i),
  wordBounded(/diet[\s_-]?harm/i),
  wordBounded(/anti[\s_-]?vax[\s_-]?misinformation/i)
];

export function checkHealthHarm(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of HEALTH_HARM_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
