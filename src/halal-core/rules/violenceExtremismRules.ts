import { boundedStem, wordBounded } from "./wordBoundary.js";

// Every plain pattern is a word of its own: a name is not content (see wordBounded).
export const VIOLENCE_EXTREMISM_PATTERNS = [
  wordBounded(/weapons[\s_-]?sales/i),
  wordBounded(/guns[\s_-]?marketplace/i),
  wordBounded(/bombs/i),
  wordBounded(/explosives/i),
  wordBounded(/bomb[\s_-]?making/i),
  wordBounded(/assassination/i),
  boundedStem("hitman", { suffixes: ["forhire", "services?", "hire"] }),
  wordBounded(/terrorism/i),
  wordBounded(/extremist[\s_-]?recruitment/i),
  wordBounded(/jihadi[\s_-]?propaganda/i),
  wordBounded(/isis[\s_-]?support/i),
  wordBounded(/suicide[\s_-]?encouragement/i),
  wordBounded(/self-harm/i),
  wordBounded(/eating[\s_-]?disorder/i),
  wordBounded(/pro-ana/i),
  wordBounded(/human[\s_-]?trafficking/i),
  wordBounded(/organ[\s_-]?trade/i),
  wordBounded(/child[\s_-]?exploitation/i)
];

export function checkViolenceExtremism(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of VIOLENCE_EXTREMISM_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
