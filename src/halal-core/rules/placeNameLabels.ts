// A city called Casino is not content about gambling.
//
// The content scan runs the category word lists over a file's whole text, which is right for prose and wrong for a data
// list: a country picker that carries Casino (New South Wales), Baccarat and Betting (France), Jackpot and Roulette
// (United States) and Riba (Spain) fails a build as haram_business, and an app cannot ship a country picker. This
// decides when a JSON file is a list of names rather than prose, and masks the labels that match, so the same word in a
// sentence still blocks: only a file whose shape is a list, whose labels are all short, and where the matching labels
// are a small minority, is treated as names.
//
// Everything here is deliberately conservative. A file that does not parse, is not shaped like a list, has fewer than
// MIN_LABELS labels, carries a sentence in a label, or whose matching labels are more than MAX_MATCH_SHARE of the list
// is scanned exactly as before.

const MIN_LABELS = 50;
const MAX_MATCH_SHARE = 0.1;
const MAX_LABEL_LENGTH = 80;
const STRING_LITERAL = /"((?:[^"\\]|\\.)*)"/g;

/**
 * A label is a name, not a paragraph: short, one line, no URL. It may carry a period - the port's own list has "St.
 * Louis", "Fray Luis A. Beltran" and 41 more like them - so punctuation cannot be what disqualifies a label. What
 * keeps prose out of the masking is that only a single-token label is ever masked.
 */
function isLabelShaped(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_LABEL_LENGTH) {
    return false;
  }
  return !trimmed.includes("://") && !trimmed.includes("\n");
}

/**
 * The string labels of a JSON document that is shaped like a list of names: an object whose every value is an array of
 * strings, or an array of strings. Returns null for anything else, including a document with mixed or nested values.
 */
function listLabels(node: unknown): string[] | null {
  const labels: string[] = [];
  const pushAll = (value: unknown): boolean => {
    if (!Array.isArray(value)) {
      return false;
    }
    for (const entry of value) {
      if (typeof entry !== "string") {
        return false;
      }
      labels.push(entry);
    }
    return true;
  };

  if (Array.isArray(node)) {
    return pushAll(node) ? labels : null;
  }
  if (node && typeof node === "object") {
    const values = Object.values(node as Record<string, unknown>);
    if (values.length === 0) {
      return null;
    }
    for (const value of values) {
      if (!pushAll(value)) {
        return null;
      }
    }
    return labels;
  }
  return null;
}

// Words that join the parts of a name and are legitimately lower case in it: "Riba de Ave", "Sao Jose de Ribamar",
// "Praia do Ribatejo". A label is a name when every other word starts with a capital, which is what separates a place
// name from a sentence that happens to sit in a list.
const NAME_CONNECTORS = new Set([
  "de", "do", "da", "das", "dos", "del", "della", "la", "le", "les", "el", "los", "las", "van", "von", "der", "den",
  "di", "du", "des", "sur", "sous", "am", "an", "im", "in", "of", "the", "and", "y", "e", "au", "aux", "und", "al",
  "as", "ben", "bin", "iz", "li", "te", "ten", "upon", "on",
]);

/** A label that reads as a name: at most four words, each capitalised or a joining word. */
function isNameShaped(value: string): boolean {
  const words = value.trim().split(/\s+/);
  if (words.length === 0 || words.length > 4) {
    return false;
  }
  return words.every((word) => {
    const bare = word.replace(/^[('"\-]+|[)'"\-]+$/g, "");
    if (bare.length === 0) {
      return true;
    }
    if (NAME_CONNECTORS.has(bare.toLowerCase())) {
      return true;
    }
    return /^\p{Lu}[\p{L}'’.\-]*$/u.test(bare) || bare === bare.toUpperCase();
  });
}

export interface PlaceNameLabels {
  /** The labels that matched a category check and were treated as names. */
  masked: string[];
  /** The file text with those labels blanked out, for the category checks to read instead. */
  text: string;
}

/**
 * Returns null when the file is scanned as it is, or the masked text and the labels that were masked when the file is a
 * list of names in which the matching labels are a small minority.
 */
export function placeNameLabels(
  text: string,
  matches: (value: string) => boolean,
): PlaceNameLabels | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }

  const labels = listLabels(parsed);
  if (!labels || labels.length < MIN_LABELS || !labels.every(isLabelShaped)) {
    return null;
  }

  const matching = new Set<string>();
  for (const label of labels) {
    if (matches(label)) {
      matching.add(label.toLowerCase());
    }
  }
  if (matching.size === 0 || matching.size / labels.length > MAX_MATCH_SHARE) {
    return null;
  }

  // Only a label shaped like a name is masked. A sentence that happens to sit in a list - "Online casino with real money
  // deposits" - is not a name and is scanned as it is, which is the content this exists to find.
  const masked: string[] = [];
  const maskedText = text.replace(STRING_LITERAL, (whole, inner: string) => {
    let value: string;
    try {
      value = JSON.parse(`"${inner}"`);
    } catch {
      return whole;
    }
    if (!matching.has(value.toLowerCase()) || !isNameShaped(value)) {
      return whole;
    }
    if (!masked.includes(value)) {
      masked.push(value);
    }
    return '""';
  });

  return { masked, text: maskedText };
}
