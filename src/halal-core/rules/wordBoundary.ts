// Word-bounded matching for short stems that also sit inside ordinary words and
// place names ("riba" in Guariba, "zina" in Palazzina, "hitman" in Whitman,
// "betting" in Bettingen). Plain substring matching flagged those as haram.
//
// A stem matches only as its own word or as part of a compound the text itself
// marks:
//   - not inside a longer run of letters ("Guariba", "Ribadeo" do not match),
//   - but "riba_loans", "riba-calculator", "RibaFinance", "OnlineBetting" and
//     "riba2" do match, because a non-letter or a lower-to-upper case change
//     ends the word,
//   - and a short list of glued compounds that are clearly the same topic
//     ("ribaloans", "onlinebetting") also match.
// All-caps text ("ZINAPECUARO") is one word, so it does not match either.
// The regexes carry no "i" flag on purpose: case is part of the boundary test.
// Variant normalization (leetspeak, spacing, homoglyphs) still runs first.

function caseless(text: string): string {
  return [...text.toLowerCase()]
    .map((char) => (char.toUpperCase() === char ? char : `[${char}${char.toUpperCase()}]`))
    .join("");
}

export function boundedStem(
  stem: string,
  options: { prefixes?: string[]; suffixes?: string[] } = {},
): RegExp {
  const lower = stem.toLowerCase();
  const first = caseless(lower[0]);
  const firstUpper = lower[0].toUpperCase();
  const rest = caseless(lower.slice(1));
  const prefixes = (options.prefixes ?? []).map(caseless);
  const suffixes = (options.suffixes ?? []).map(caseless);

  // Left edge: start of a word, a camelCase hump, or right after a glued prefix.
  const leftAlternatives = [
    `(?<!\\p{L})${first}`,
    `(?<=\\p{Ll})${firstUpper}`,
  ];
  if (prefixes.length > 0) {
    leftAlternatives.push(`(?<=(?<!\\p{L})(?:${prefixes.join("|")}))${first}`);
  }

  // Right edge: end of a word, a camelCase hump, or a glued suffix.
  const rightAlternatives = ["(?!\\p{L})", "(?<=\\p{Ll})(?=\\p{Lu})"];
  if (suffixes.length > 0) {
    rightAlternatives.push(`(?=(?:${suffixes.join("|")})(?:(?!\\p{L})|(?<=\\p{Ll})(?=\\p{Lu})))`);
  }

  return new RegExp(`(?:${leftAlternatives.join("|")})${rest}(?:${rightAlternatives.join("|")})`, "u");
}
