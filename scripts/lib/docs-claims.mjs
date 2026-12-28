// Comparing the numbers a README states with the numbers one build measured.
//
// Split out of scripts/check-docs-numbers.mjs so it can be tested without building an app: the script owns the build and
// the prose, this owns the comparison. It collects every problem rather than stopping at the first one, because on
// 28 Dec 2026 four README figures had gone stale and each run reported one of them, so finding four took four builds.

/**
 * @param {object} input
 * @param {Array<{label: string, phrase: RegExp, number?: number|null, key?: string, owner?: () => number}>} input.claims
 * @param {string} input.readme
 * @param {Record<string, number>} input.measured
 * @param {(claim: object) => string} [input.sourceOf]
 * @returns {{checked: number, problems: Array<object>}}
 */
export function collectClaimMismatches({ claims, readme, measured, sourceOf = () => "" }) {
  const problems = [];
  let checked = 0;
  for (const claim of claims) {
    const match = readme.match(claim.phrase);
    if (!match) {
      problems.push({ kind: "missing", label: claim.label, phraseText: String(claim.phrase) });
      continue;
    }
    const stated = claim.number ?? Number(match[1].replace(/,/g, ""));
    const actual = claim.owner ? claim.owner() : measured[claim.key];
    if (stated !== actual) {
      problems.push({
        kind: "mismatch",
        label: claim.label,
        stated,
        actual,
        phrase: claim.phrase,
        phraseText: String(claim.phrase),
        source: sourceOf(claim),
      });
      continue;
    }
    checked += 1;
  }
  return { checked, problems };
}

/** The sentence a claim's phrase sits in, for a failure message that shows the reader what it read. */
export function sentenceAround(readme, phrase) {
  const pattern = phrase instanceof RegExp ? phrase : new RegExp(String(phrase));
  const at = readme.search(pattern);
  if (at === -1) return "";
  const from = readme.lastIndexOf(". ", at) + 2;
  const to = readme.indexOf(". ", at + 1);
  return readme.slice(from, to === -1 ? at + 240 : to + 1).replace(/\s+/g, " ").trim();
}
