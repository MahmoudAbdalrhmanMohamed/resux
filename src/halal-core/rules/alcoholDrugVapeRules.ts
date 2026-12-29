import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded).
export const ALCOHOL_DRUG_VAPE_PATTERNS = [
  wordBounded(/alcohol[\s_-]?store/i),
  wordBounded(/liquor[\s_-]?store/i),
  wordBounded(/vape[\s_-]?store/i),
  wordBounded(/vaporizer[\s_-]?shop/i),
  wordBounded(/tobacco[\s_-]?store/i),
  wordBounded(/weed[\s_-]?dispensary/i),
  wordBounded(/marijuana[\s_-]?delivery/i),
  wordBounded(/narcotics/i),
  wordBounded(/recreational[\s_-]?drugs/i),
  wordBounded(/intoxicants/i)
];

export function checkAlcoholDrugVape(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of ALCOHOL_DRUG_VAPE_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
