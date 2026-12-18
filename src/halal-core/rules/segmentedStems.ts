// Word segmentation for glued short stems.
//
// boundedStem matches a stem at a word edge, a camelCase hump, or inside a
// short list of known glued compounds ("ribaloans", "hitmanforhire"). An
// evader can glue a stem to any other word instead ("ribamortgage",
// "bettingexpert") and no affix list can enumerate those. Plain substring
// matching is not an option: it flagged Guariba, Palazzina and Whitman.
//
// This pass flags a run of letters only when the WHOLE run parses into real
// words and one of them is a guarded stem: "ribamortgage" splits riba +
// mortgage, so it is flagged; "Guariba", "abetting" and "whitman" do not
// parse into dictionary words plus the stem, so they stay clean. Single
// letters are not dictionary words here, which keeps "azina" and "abetting"
// out even when they start with "a".

const GUARDED_STEMS = ["riba", "zina", "betting", "hitman"] as const;
export type GuardedStem = (typeof GUARDED_STEMS)[number];

export const STEM_CATEGORIES: Record<GuardedStem, string> = {
  riba: "ribaFinance",
  zina: "adultContent",
  betting: "gambling",
  hitman: "violence",
};

// Words a stem can plausibly be glued to. Two letters or more, common English
// only. This list only ever WIDENS what parses; a parse still needs a guarded
// stem, so adding a word here can never flag clean text on its own.
const SEGMENT_WORDS = new Set([
  "adult", "app", "apps", "bank", "bet", "bets", "bonus", "book", "buy",
  "cam", "cams", "card", "cards", "cash", "center", "centre", "cheap",
  "city", "club", "date", "dates", "dating", "deal", "deals", "easy",
  "escort", "expert", "fast", "finance", "for", "free", "game", "games",
  "girl", "girls", "group", "guide", "hire", "home", "hot", "house", "hub",
  "land", "life", "live", "loan", "loans", "love", "mall", "man", "market",
  "money", "mortgage", "net", "new", "news", "now", "offer", "offers",
  "online", "page", "pal", "pay", "pics", "place", "play", "plus", "porn",
  "pro", "review", "reviews", "search", "sell", "service", "services",
  "sex", "shop", "site", "sites", "spot", "store", "tips", "top", "town",
  "video", "videos", "web", "win", "wins", "world", "xxx", "zone",
]);

const MIN_TOKEN_LENGTH = 5;
const TOKEN_PATTERN = /[a-zA-Z]+/g;
const MAX_CACHE_ENTRIES = 4096;
const MAX_CACHED_TOKEN_LENGTH = 40;
const MAX_WORD_LENGTH = Math.max(...[...SEGMENT_WORDS, ...GUARDED_STEMS].map((word) => word.length));
const stemLookup = new Set<string>(GUARDED_STEMS);
const parseCache = new Map<string, GuardedStem | null>();

function segmentToken(token: string): GuardedStem | null {
  const cacheable = token.length <= MAX_CACHED_TOKEN_LENGTH;
  const cached = cacheable ? parseCache.get(token) : undefined;
  if (cached !== undefined) return cached;
  const result = computeSegmentation(token);
  if (cacheable) {
    if (parseCache.size >= MAX_CACHE_ENTRIES) parseCache.clear();
    parseCache.set(token, result);
  }
  return result;
}

function computeSegmentation(token: string): GuardedStem | null {
  const stem = GUARDED_STEMS.find((candidate) => token.includes(candidate));
  if (!stem) return null;

  // Four reachable states at each offset: neither word kind, a stem, a partner, or both. Reaching the end with
  // both implies at least two pieces. A dictionary word cannot cross more than MAX_WORD_LENGTH offsets, so a
  // ring holds all the state we need even for a very long token. Neither text nor token length bounds the scan.
  const offsets = new Uint8Array(MAX_WORD_LENGTH + 1);
  offsets[0] = 1;
  let unreachable = 0;
  for (let start = 0; start < token.length; start += 1) {
    const slot = start % offsets.length;
    const reachable = offsets[slot];
    offsets[slot] = 0;
    if (reachable === 0) {
      unreachable += 1;
      if (unreachable >= MAX_WORD_LENGTH) return null;
      continue;
    }
    unreachable = 0;
    const maxEnd = Math.min(token.length, start + MAX_WORD_LENGTH);
    for (let end = start + 2; end <= maxEnd; end += 1) {
      const piece = token.slice(start, end);
      const kinds = (stemLookup.has(piece) ? 1 : 0) | (SEGMENT_WORDS.has(piece) ? 2 : 0);
      if (kinds === 0) continue;
      const next = end % offsets.length;
      for (let state = 0; state < 4; state += 1) {
        if (!(reachable & (1 << state))) continue;
        if (kinds & 1) offsets[next] |= 1 << (state | 1);
        if (kinds & 2) offsets[next] |= 1 << (state | 2);
      }
    }
  }
  return (offsets[token.length % offsets.length] & (1 << 3)) ? stem : null;
}

export interface SegmentedStemFinding {
  token: string;
  stem: GuardedStem;
}

export function findSegmentedStems(text: string): SegmentedStemFinding[] {
  const findings = new Map<string, GuardedStem>();
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    const token = match[0].toLowerCase();
    if (token.length < MIN_TOKEN_LENGTH || stemLookup.has(token)) {
      continue;
    }
    const stem = segmentToken(token);
    if (stem) {
      findings.set(token, stem);
    }
  }
  return [...findings.entries()].map(([token, stem]) => ({ token, stem }));
}

// Checker shape used by withVariants and the keyword rule files.
export function checkSegmentedStems(text: string): string[] {
  return findSegmentedStems(text).map((finding) => finding.token);
}
