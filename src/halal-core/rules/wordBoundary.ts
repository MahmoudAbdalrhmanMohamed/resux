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

// The same "a term is its own word" rule for a term that is unambiguous on its own ("casino", "csam", "keylogger"): the
// match may not sit inside a longer run of letters or digits.
//
// Why: a build of a real app was BLOCKED on "cSam" inside a minified identifier in a third-party bundle. A BLOCK cannot
// be waived by any flag, config or approval, so the only route the tool left was renaming the minifier's identifiers -
// getting past the guard, and again for every bundle the project ever ships. A name is not text anybody can read.
//
// A non-letter, non-digit ends a word: a space, punctuation, a quote, a slash, a hyphen, an underscore. So prose, a
// string literal, a slug, a route and an env var name ("CASINO_API_KEY") still match, and a name ("_kExcSam9fQ",
// "cSampler", "antimalware") does not. A plural "s" is the same word, so "casinos" and "keyloggers" still match.
//
// The stems in boundedStem above keep their own rule, which ends a word at a camelCase hump on purpose
// ("RibaFinance"): a three- or four-letter stem cannot do without the compound forms, and that trade is recorded there.
// A whole word can do without it.
export function wordBounded(pattern: RegExp): RegExp {
  const flags = pattern.flags.includes("u") ? pattern.flags : `${pattern.flags}u`;
  return new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${pattern.source})(?:(?![\\p{L}\\p{N}])|(?=[sS](?![\\p{L}\\p{N}])))`,
    flags,
  );
}
