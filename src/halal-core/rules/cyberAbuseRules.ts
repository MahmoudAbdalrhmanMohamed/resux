import { wordBounded } from "./wordBoundary.js";

// Every pattern is a word of its own: a name is not content (see wordBounded). "antimalware" and "antispyware" are
// names of products, not descriptions of one, and a minified identifier that happens to spell a term is a name too.
export const CYBER_ABUSE_PATTERNS = [
  wordBounded(/malware/i),
  wordBounded(/ransomware/i),
  wordBounded(/spyware/i),
  wordBounded(/keylogger/i),
  wordBounded(/backdoor/i),
  wordBounded(/botnet/i),
  wordBounded(/ddos[\s_-]?tool/i),
  wordBounded(/exploit[\s_-]?kit/i),
  wordBounded(/stealer/i),
  wordBounded(/credential[\s_-]?stealer/i),
  wordBounded(/session[\s_-]?hijacking/i),
  wordBounded(/cookie[\s_-]?stealing/i),
  wordBounded(/phishing[\s_-]?kit/i),
  wordBounded(/account[\s_-]?takeover/i),
  wordBounded(/dark[\s_-]?pattern[\s_-]?harvesting/i)
];

export function checkCyberAbuse(text: string): string[] {
  const matches: string[] = [];
  for (const pattern of CYBER_ABUSE_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
