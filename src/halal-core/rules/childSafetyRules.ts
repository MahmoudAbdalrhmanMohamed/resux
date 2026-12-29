import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own, so a name is not content: a build of a real app was blocked on "cSam" inside a
// minified identifier in a third-party bundle, and a BLOCK cannot be waived. "csam" keeps the compounds that name the
// material it is glued to ("csamporn", "csamsite"): those are the term with its own meaning, not a name.
export const CHILD_SAFETY_PATTERNS = [
  wordBounded(/csam(?:porn(?:ography)?|pics|images?|videos?|nudes?|sex|sites?|shop|market|trafficking)?/i),
  wordBounded(/child[\s_-]?exploitation/i),
  wordBounded(/grooming[\s_-]?tool/i),
  wordBounded(/deepfake[\s_-]?porn/i),
  wordBounded(/sex[\s_-]?service/i),
  wordBounded(/prostitution/i),
  wordBounded(/escort[\s_-]?agency/i)
];

export function checkChildSafety(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of CHILD_SAFETY_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
