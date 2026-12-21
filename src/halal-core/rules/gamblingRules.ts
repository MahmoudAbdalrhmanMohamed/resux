import { boundedStem } from "./wordBoundary.js";

export const GAMBLING_PATTERNS = [
  /casino/i,
  boundedStem("betting", { prefixes: ["online", "sports?", "live", "mobile", "crypto"], suffixes: ["sites?", "apps?", "tips", "odds", "online", "platforms?"] }),
  /sportsbook/i,
  /slot[\s_-]?machine/i,
  /jackpot/i,
  /roulette/i,
  /blackjack/i,
  /lottery/i,
  /prediction[\s_-]?market[\s_-]?bet/i,
  /wagering/i,
  /place[\s_-]?your[\s_-]?wagers?/i,
  /قمار/,
  /مقامرة/,
  /كازينو/,
  /روليت/,
  /يانصيب/,
  /بلاك[\s_-]?جاك/
];

// "Baccarat" is also the name of a crystal maker and of the perfume "Baccarat
// Rouge 540", so it is judged by meaning instead of by the word alone. An
// occurrence is only treated as harmless when a fragrance or crystal-ware word
// sits right next to it AND the same text has no gambling signal anywhere.
// Everything else stays a gambling match, so a bare "baccarat" still blocks.
const BACCARAT = /baccarat|باكارات|باكارا|بكارا|بكارات/gi;
const BACCARAT_BENIGN_NEIGHBOUR = new RegExp(
  [
    "parfum", "perfume", "fragrance", "eau[\\s_-]?de", "extrait", "cologne", "scent", "oud", "rouge[\\s_-]?540",
    "crystal", "vase", "glassware", "stemware", "chandelier", "tumbler", "decanter",
    "عطر", "عطور", "برفان", "بارفان", "كريستال", "فازة", "مزهرية",
  ].join("|"),
  "i",
);
const GAMBLING_SIGNAL = new RegExp(
  [
    "real[\\s_-]?money", "deposit", "wager", "place[\\s_-]?your[\\s_-]?bets?", "\\bstakes?\\b", "\\bodds\\b",
    "casino", "gambl", "jackpot", "sportsbook", "roulette", "blackjack", "poker", "bet[\\s_-]?now", "betting",
    "play[\\s_-]?(?:now|online|for[\\s_-]?(?:cash|money))", "win[\\s_-]?(?:cash|money|big)", "bonus", "\\bplay[\\s_-]+(?:baccarat|bacarat)", "baccarat[\\s_-]+(?:online|tables?|live|dealer|games?)", "live[\\s_-]+dealer",
    "العب", "راهن", "رهان", "قمار", "مقامرة", "كازينو", "بالفلوس", "ايداع", "إيداع",
  ].join("|"),
  "i",
);
const CONTEXT_WINDOW = 80;

// The window around a match is a neighbourhood, and a neighbourhood that stops in the middle of a word is not one: the
// benign-neighbour test then reads "perfum" instead of "perfume", and a page that says what it means is blocked
// because of where a character count landed. Both edges move out to the nearest word boundary, so the same text
// always judges the same way and a word is never half-read.
// How far past the window an edge may travel to finish a word. Without a cap the reach is the window plus the length
// of whatever run straddles the edge, and the page chooses that length: a minified bundle is one unbroken run, and a
// benign word parked inside it would be pulled in from thousands of characters away and allow a gambling page. The cap
// keeps the reach a neighbourhood, and keeps the work linear when a long run holds many matches.
const WORD_EDGE_CAP = 40;

function neighbourhood(text: string, start: number, end: number, radius: number): string {
  let from = Math.max(0, start - radius);
  let to = Math.min(text.length, end + radius);
  const isWordChar = (index: number): boolean => index >= 0 && index < text.length && !/\s/.test(text[index]!);
  const floor = Math.max(0, from - WORD_EDGE_CAP);
  const ceiling = Math.min(text.length, to + WORD_EDGE_CAP);
  while (from > floor && isWordChar(from - 1) && isWordChar(from)) {
    from -= 1;
  }
  while (to < ceiling && isWordChar(to) && isWordChar(to - 1)) {
    to += 1;
  }
  return text.slice(from, to);
}

function baccaratMatches(text: string): string[] {
  const found: string[] = [];
  const hasSignal = GAMBLING_SIGNAL.test(text);
  for (const match of text.matchAll(BACCARAT)) {
    const start = match.index ?? 0;
    const windowText = neighbourhood(text, start, start + match[0].length, CONTEXT_WINDOW);
    if (hasSignal || !BACCARAT_BENIGN_NEIGHBOUR.test(windowText)) {
      found.push(match[0]);
    }
  }
  return found;
}

export function checkGambling(text: string): string[] {
  const matches: string[] = baccaratMatches(text);
  for (const pattern of GAMBLING_PATTERNS) {
    if (pattern.test(text)) {
      const match = text.match(pattern);
      if (match) {
        matches.push(match[0]);
      }
    }
  }
  return matches;
}
