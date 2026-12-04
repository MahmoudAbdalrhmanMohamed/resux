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

const MAX_TEXT_LENGTH = 2_000_000;
const MIN_TOKEN_LENGTH = 5;
const MAX_TOKEN_LENGTH = 40;
const TOKEN_PATTERN = /[a-zA-Z]+/g;

const stemLookup = new Map<string, GuardedStem>();
for (const stem of GUARDED_STEMS) {
  stemLookup.set(stem, stem);
}

// Decisions are memoized across the whole run: degenerate input repeats the
// same token, so each distinct token pays the segmentation cost once.
const parseCache = new Map<string, GuardedStem | null>();

function segmentToken(token: string): GuardedStem | null {
  const cached = parseCache.get(token);
  if (cached !== undefined) {
    return cached;
  }
  const result = computeSegmentation(token);
  parseCache.set(token, result);
  return result;
}

function computeSegmentation(token: string): GuardedStem | null {
  const length = token.length;
  let anyStem = false;
  for (const stem of GUARDED_STEMS) {
    if (token.includes(stem)) {
      anyStem = true;
      break;
    }
  }
  if (!anyStem) {
    return null;
  }

  // Exact search over tilings, not a greedy first fit: a tiling counts only
  // when the whole token parses into pieces of two letters or more, with at
  // least two pieces, one guarded stem, and one non-stem partner word.
  const stemIndex = new Map<GuardedStem, number>();
  GUARDED_STEMS.forEach((stem, index) => stemIndex.set(stem, index));
  const memo = new Map<string, boolean>();

  const tiles = (i: number, stemMask: number, hasPartner: boolean, hasTwoPieces: boolean): boolean => {
    if (i === length) {
      return stemMask !== 0 && hasPartner && hasTwoPieces;
    }
    const key = `${i}|${stemMask}|${hasPartner ? 1 : 0}|${hasTwoPieces ? 1 : 0}`;
    const seen = memo.get(key);
    if (seen !== undefined) {
      return seen;
    }
    let ok = false;
    for (let end = i + 2; end <= length; end += 1) {
      const piece = token.slice(i, end);
      const stem = stemLookup.get(piece);
      if (stem === undefined && !SEGMENT_WORDS.has(piece)) {
        continue;
      }
      const nextMask = stem === undefined ? stemMask : stemMask | (1 << (stemIndex.get(stem) ?? 0));
      if (tiles(end, nextMask, hasPartner || stem === undefined, true)) {
        ok = true;
        break;
      }
    }
    memo.set(key, ok);
    return ok;
  };

  if (!tiles(0, 0, false, false)) {
    return null;
  }
  for (const stem of GUARDED_STEMS) {
    if (token.includes(stem)) {
      return stem;
    }
  }
  return null;
}

export interface SegmentedStemFinding {
  token: string;
  stem: GuardedStem;
}

export function findSegmentedStems(text: string): SegmentedStemFinding[] {
  if (text.length > MAX_TEXT_LENGTH) {
    return [];
  }
  const findings = new Map<string, GuardedStem>();
  for (const match of text.toLowerCase().matchAll(TOKEN_PATTERN)) {
    const token = match[0];
    if (token.length < MIN_TOKEN_LENGTH || token.length > MAX_TOKEN_LENGTH || stemLookup.has(token)) {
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
