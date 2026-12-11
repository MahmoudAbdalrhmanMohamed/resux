// Deterministic text normalization for the Halal Core keyword rules.
import { blankGeneratedRuns } from "../scanner/neutralizeBlobs.js";
//
// The keyword rules match plain text. Without normalization they are bypassed
// by trivial edits: zero-width characters, lookalike letters, HTML entities,
// letter spacing, leetspeak and string-literal concatenation. Every checker is
// run over the original text and over these variants, so a match on any
// variant counts. Variants only ever ADD matches; none can hide one.

// Built from code points so the character class holds no combined sequences.
const INVISIBLE_CODE_POINTS: Array<[number, number]> = [
  [0x00AD, 0x00AD], [0x034F, 0x034F], [0x061C, 0x061C], [0x180E, 0x180E],
  [0x200B, 0x200F], [0x202A, 0x202E], [0x2060, 0x2064], [0x2066, 0x2069],
  [0xFE00, 0xFE0F], [0xFEFF, 0xFEFF],
];
const INVISIBLE = new RegExp(
  `[${INVISIBLE_CODE_POINTS.map(([from, to]) => from === to
    ? `\\u${from.toString(16).padStart(4, "0")}`
    : `\\u${from.toString(16).padStart(4, "0")}-\\u${to.toString(16).padStart(4, "0")}`).join("")}]`,
  "g",
);
const COMBINING_MARKS = /\p{M}/gu;
const ARABIC_TATWEEL = /\u0640/g;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", shy: "",
  zwnj: "", zwj: "",
};

// Cyrillic and Greek letters that look like Latin letters (lowercase after toLowerCase).
const CONFUSABLES: Record<string, string> = {
  "\u0430": "a", "\u0435": "e", "\u043E": "o", "\u0440": "p", "\u0441": "c",
  "\u0445": "x", "\u0443": "y", "\u0456": "i", "\u0458": "j", "\u0455": "s",
  "\u04CF": "l", "\u0501": "d", "\u051B": "q", "\u051D": "w", "\u0432": "b",
  "\u043D": "h", "\u043A": "k", "\u043C": "m", "\u0442": "t", "\u0437": "3",
  "\u03B1": "a", "\u03BF": "o", "\u03B5": "e", "\u03B9": "i", "\u03BD": "v",
  "\u03C1": "p", "\u03C4": "t", "\u03BA": "k", "\u03C5": "u", "\u03C7": "x",
  "\u03B2": "b", "\u03B7": "n", "\u03BC": "u", "\u03C9": "w",
};

const LEET: Record<string, string> = {
  "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "8": "b",
  "@": "a", "$": "s", "!": "i", "|": "l",
};

const LEET_TOKEN =
  /(?<![A-Za-z0-9@$!|])(?=[A-Za-z0-9@$!|]*[0-9@$!|])[A-Za-z0-9@$!|]{3,}/g;

export function decodeEntities(text: string): string {
  // Returning the entity as written when it cannot be decoded is not a fail-open: String.fromCodePoint throws only
  // for a code point that cannot represent a character at all (above 0x10FFFF, at or below zero, non-finite), so there
  // is no character being hidden, and the raw form is still scanned as literal text. Same for the escape decoder below.
  let current = text;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = current.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,8}));?/g, (whole, dec, hex, name) => {
      if (dec !== undefined || hex !== undefined) {
        const code = dec !== undefined ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
        if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
          return whole;
        }
        try {
          return String.fromCodePoint(code);
        } catch {
          return whole;
        }
      }
      const named = NAMED_ENTITIES[String(name).toLowerCase()];
      return named === undefined ? whole : named;
    });
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

// Join "a" + "b", 'a' + 'b', `a` + `b` and ["a", "b"].join("") into one literal.
export function foldStringConcatenation(text: string): string {
  let current = text;
  for (let pass = 0; pass < 4; pass += 1) {
    let next = current.replace(/(["'`])[ \t]*\+[ \t\r\n]*(["'`])/g, "");
    next = next.replace(
      /\[([^[\]]{0,4000})\]\s*\.join\(\s*(?:(["'`])([^"'`\n]*)\2)?\s*\)/g,
      (whole, items: string, _q: string | undefined, separator: string | undefined) => {
        const itemPattern = /(["'`])([^"'`\n]*)\1[ \t\r\n]*,?[ \t\r\n]*/y;
        const parts: string[] = [];
        let index = 0;
        const trimmed = items.trimStart();
        while (index < trimmed.length) {
          itemPattern.lastIndex = index;
          const match = itemPattern.exec(trimmed);
          if (!match) return whole;
          parts.push(match[2]);
          index = itemPattern.lastIndex;
        }
        if (parts.length === 0) return whole;
        return `"${parts.join(separator ?? ",")}"`;
      },
    );
    next = next.replace(/(["'`])\s*\.concat\(\s*(["'`])/g, "");
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

// "\\u0063asino", "\\x63asino", "\\63 asino" (CSS) and "ca%73ino" -> plain letters.
export function decodeEscapes(text: string): string {
  const code = (value: string, radix: number): string | undefined => {
    const point = Number.parseInt(value, radix);
    if (!Number.isFinite(point) || point <= 0 || point > 0x10ffff) return undefined;
    try {
      return String.fromCodePoint(point);
    } catch {
      return undefined;
    }
  };
  return text
    .replace(/\\u\{([0-9a-fA-F]{1,6})\}|\\u([0-9a-fA-F]{4})|\\x([0-9a-fA-F]{2})|\\([0-9a-fA-F]{2,6})[ \t]?|%([0-9a-fA-F]{2})/g,
      (whole, braced, u4, x2, css, pct) => {
        const decoded = braced !== undefined ? code(braced, 16)
          : u4 !== undefined ? code(u4, 16)
          : x2 !== undefined ? code(x2, 16)
          : css !== undefined ? code(css, 16)
          : code(pct, 16);
        return decoded === undefined ? whole : decoded;
      });
}

// "ca<!-- -->sino" and "ca<span></span>sino" -> "casino".
export function stripMarkupSplits(text: string): string {
  return text
    .replace(/<!--[\s\S]{0,2000}?-->/g, "")
    .replace(/(?<=[A-Za-z])(?:<\/?[A-Za-z][A-Za-z0-9-]{0,20}(?:\s[^<>]{0,200})?>)+(?=[A-Za-z])/g, "");
}

const CONFUSABLE_CHARS = new RegExp(`[${Object.keys(CONFUSABLES).join("")}]`, "g");
const CONFUSABLE_PROBE = new RegExp(CONFUSABLE_CHARS.source);

// Text with no lookalike letter (almost every page) is returned as is; only the lookalikes are rewritten.
export function mapConfusables(text: string): string {
  if (!CONFUSABLE_PROBE.test(text)) return text;
  return text.replace(CONFUSABLE_CHARS, (char) => CONFUSABLES[char] ?? char);
}

export function normalizeText(text: string): string {
  const folded = foldStringConcatenation(decodeEntities(text.normalize("NFKC")));
  const stripped = folded.replace(INVISIBLE, "").normalize("NFD").replace(COMBINING_MARKS, "").replace(ARABIC_TATWEEL, "");
  return mapConfusables(stripped.toLowerCase()).normalize("NFC");
}

// Leetspeak only inside tokens that mix letters with digit/symbol stand-ins.
export function undoLeetspeak(text: string): string {
  // Matches only a whole run of 3+ token characters that holds a stand-in, so the callback never runs for the
  // plain words that make up most of a page. A run without a letter (a number) is left alone.
  return text.replace(LEET_TOKEN, (token) =>
    /[A-Za-z]/.test(token) ? token.replace(/[0-9@$!|]/g, (char) => LEET[char] ?? char) : token);
}

// "b a c c a r a t", "c.a.s.i.n.o", "b-e-t-t-i-n-g" -> joined letters.
export function collapseLetterSpacing(text: string): string {
  return text.replace(/(?<![a-z0-9])(?:[a-z][ \t._*\-]){3,}[a-z](?![a-z0-9])/g, (run) => run.replace(/[ \t._*\-]/g, ""));
}

export type ScanVariantKind =
  | "raw"
  | "normalized"
  | "leetspeak"
  | "leetspeak-raw"
  | "collapsed-letters"
  | "collapsed-letters-leetspeak"
  | "unescaped"
  | "unescaped-normalized"
  | "unescaped-leetspeak"
  | "unescaped-collapsed-letters";

/**
 * The variants scanVariants returns, each with the name of the transform that produced it. A hit that is not in the raw
 * text has to say which transform found it: a report that can only say "a normalized form of the text" leaves the
 * developer with nothing to look at, which is how a false positive in a bundle becomes a build nobody can unblock.
 */
export function scanNamedVariants(text: string): Array<{ kind: ScanVariantKind; text: string }> {
  const input = text;
  const normalized = normalizeText(input);
  const collapsed = collapseLetterSpacing(normalized);
  const named: Array<{ kind: ScanVariantKind; text: string }> = [
    { kind: "raw", text: input },
    { kind: "normalized", text: normalized },
    { kind: "leetspeak", text: undoLeetspeak(normalized) },
    // Keep the original letter case so a camelCase boundary survives the undo (getR1baQuote).
    { kind: "leetspeak-raw", text: undoLeetspeak(input) },
    { kind: "collapsed-letters", text: collapsed },
    { kind: "collapsed-letters-leetspeak", text: undoLeetspeak(collapsed) },
  ];
  // Escapes and markup splits are decoded first, then normalized like the plain text.
  const unescaped = stripMarkupSplits(decodeEscapes(input));
  if (unescaped !== input) {
    const unescapedNormalized = normalizeText(unescaped);
    named.push(
      { kind: "unescaped", text: unescaped },
      { kind: "unescaped-normalized", text: unescapedNormalized },
      { kind: "unescaped-leetspeak", text: undoLeetspeak(unescapedNormalized) },
      { kind: "unescaped-collapsed-letters", text: collapseLetterSpacing(unescapedNormalized) },
    );
  }
  // A text two transforms produced the same way keeps its first name, in the order scanVariants returns them.
  const seen = new Set<string>();
  return named.filter((variant) => {
    if (seen.has(variant.text)) {
      return false;
    }
    seen.add(variant.text);
    return true;
  });
}

export function scanVariants(text: string): string[] {
  return scanNamedVariants(text).map((variant) => variant.text);
}

// Every keyword rule in defaultBlockedRules.ts wraps its checker with withVariants, and each rule is called with the
// same text in sequence, so the blanking and normalization passes would run fourteen times per build. Measured on a
// synthetic minified bundle: blanking costs about 165 ms per MB and the variant set about 40 ms per MB, which is about
// 2.9 s per MB of bundle across fourteen rules and about 205 ms per MB with this cache in front of them.
//
// The cache holds one entry, keyed on the exact input string. A different text can never be served the previous text's
// variants: the check is string equality, which compares a different string by its contents, so only an identical
// string hits. The common case compares the same string object, which is a reference check and costs nothing.
let cachedVariantsInput: string | undefined;
let cachedVariants: string[] | undefined;

export function variantsFor(text: string): string[] {
  if (cachedVariantsInput === text && cachedVariants !== undefined) {
    return cachedVariants;
  }
  const variants = scanVariants(blankGeneratedRuns(text));
  cachedVariantsInput = text;
  cachedVariants = variants;
  return variants;
}

export function withVariants(check: (text: string) => string[]): (text: string) => string[] {
  return (text: string) => {
    const seen = new Set<string>();
    const out: string[] = [];
    const push = (match: string) => {
      const key = match.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(match);
      }
    };
    // The raw text is checked unchanged, so the whole file is covered whatever the variants do below.
    for (const match of check(text)) {
      push(match);
    }
    // The normalized variants are computed from a copy with machine-generated base64 and hex runs blanked: a hash is
    // not written text, and a leetspeak or letter-spacing transform over one can invent a keyword by chance.
    for (const variant of variantsFor(text)) {
      if (variant === text) {
        continue;
      }
      for (const match of check(variant)) {
        push(match);
      }
    }
    return out;
  };
}
