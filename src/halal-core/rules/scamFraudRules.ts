import { boundedStem, wordBounded } from "./wordBoundary.js";

// Every plain pattern is a word of its own: a name is not content (see wordBounded).
export const SCAM_FRAUD_PATTERNS = [
  wordBounded(/phishing/i),
  wordBounded(/card[\s_-]?stealer/i),
  wordBounded(/cc[\s_-]?grabber/i),
  wordBounded(/fake[\s_-]?login/i),
  wordBounded(/fake[\s_-]?payment/i),
  wordBounded(/bank[\s_-]?verification/i),
  wordBounded(/identity[\s_-]?theft/i),
  wordBounded(/fake[\s_-]?document/i),
  wordBounded(/passport[\s_-]?generator/i),
  wordBounded(/money[\s_-]?laundering/i),
  wordBounded(/sanctions[\s_-]?evasion/i),
  wordBounded(/tax[\s_-]?evasion/i),
  wordBounded(/counterfeit[\s_-]?goods/i),
  wordBounded(/stolen[\s_-]?card/i),
  wordBounded(/\bcarding[\s_-]?(?:forum|site|method|tutorial|guide|group|shop|cashout|clone|bin|tool|software|cvv|hack|carder)\b/i),
  // Word-bounded: a plain substring also matched "dumpster" (Font Awesome's .fa-dumpster icon classes, waste
  // services). "dumps" as its own word, in a compound the text marks ("card-dumps", "CardDumps") or glued to a
  // card-fraud word ("carddumps", "dumpsshop") still matches.
  boundedStem("dumps", { prefixes: ["card", "cc", "cvv", "bank", "atm", "track", "ssn", "fullz"], suffixes: ["shop", "store", "market", "sale", "forsale", "seller", "online"] }),
  wordBounded(/cvv[\s_-]?shop/i)
];

export function checkScamFraud(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of SCAM_FRAUD_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
