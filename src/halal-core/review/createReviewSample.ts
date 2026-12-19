import { redactSensitiveData } from "../ai/redactSensitiveData.js";

const FILE_EXCERPT_LIMIT = 100;
const TRANSLATION_LIMIT = 50;
// Long enough to name every path a real project leaves out, with a count for the rest. The count is not a stand-in for
// the list: a reader has to be able to tell "these 50 paths were left out" from "these 50 paths were left out and 300
// more were not named here", so a list that stops says how many it stopped before.
const SKIP_LIST_LIMIT = 50;

// Files the content scan never opens, whatever the project contains. A sample that stayed quiet about them would read
// as a description of the whole project.
const NEVER_IN_THIS_SAMPLE = [
  "Binary and non-text files (images, fonts, archives): the content scan does not read them, so nothing from them is in this sample.",
  "package-lock.json, .gitignore and .gitattributes: the content scan does not read them.",
];

/**
 * A redacted sample for human review. It is never an integrity or policy verdict: it carries no status, nothing in it
 * can allow or block a build, and it states in the artifact itself what it did not include. The question it answers is
 * "what does this project look like", and the answer is a sample of the text the scan read, never a statement that the
 * rest of the project was read and found clean.
 */
export function createReviewSample(scannedData: {
  routes: string[];
  pages: string[];
  components: string[];
  metadata: { title?: string; description?: string };
  envNames: string[];
  dependencies: Record<string, string>;
  i18nWords: string[];
  contentTexts: Array<{ file: string; text: string }>;
  endpoints: string[];
  /** Paths the content scan left out, with the reason. Named here so the sample can say what it has nothing from. */
  scanSkips?: Array<{ path: string; reason: string }>;
  /** Data files the project owner allowed the scan to skip. Read as data, never keyword-checked. */
  allowedData?: { applied: Array<{ path: string; sha256: string; reason: string }> };
}) {
  // We sanitize and summarize file structures instead of raw source code blocks
  const filesSummary = scannedData.contentTexts.map(f => {
    // Redact contents first
    const redactedText = redactSensitiveData(f.text);

    // Abstract the AST content structure to avoid sending code lines
    const forms = (redactedText.match(/<form[^>]*>([\s\S]*?)<\/form>/gi) || []).map(form => {
      const inputs = (form.match(/<input[^>]*>/gi) || []).map(input => {
        const typeMatch = input.match(/type=["']([^"']+)["']/i);
        const nameMatch = input.match(/name=["']([^"']+)["']/i);
        return {
          type: typeMatch ? typeMatch[1] : "text",
          name: nameMatch ? nameMatch[1] : "unknown"
        };
      });
      return { inputs };
    });

    const characters = f.text.length;
    const charactersShown = Math.min(characters, FILE_EXCERPT_LIMIT);

    return {
      file: f.file,
      // The text the scan read for this entry, so the excerpt below can be checked against something.
      characters,
      forms,
      // Named for what it looks for: this used to be `hasCrypto`, which read as a security finding about the file.
      mentionsHttpsOrCrypto: redactedText.includes("https:") || redactedText.includes("crypto"),
      // A fixed prefix, not a summary: how much of the entry it leaves out, so a 4,000-character file cannot read as
      // a 100-character one.
      excerpt: {
        charactersShown,
        charactersNotShown: characters - charactersShown,
      },
      snippet: redactedText.slice(0, FILE_EXCERPT_LIMIT).replace(/\s+/g, " ").trim()
    };
  });

  // A file the scan reads in chunks is listed once per chunk, so the same path can appear more than once. The sample
  // does not put a split file back together, and a reader must not add its entries up as one file's size.
  const entriesPerFile = new Map<string, number>();
  for (const entry of filesSummary) {
    entriesPerFile.set(entry.file, (entriesPerFile.get(entry.file) ?? 0) + 1);
  }

  const skips = scannedData.scanSkips ?? [];
  const skipsByReason: Record<string, number> = {};
  for (const skip of skips) {
    skipsByReason[skip.reason] = (skipsByReason[skip.reason] ?? 0) + 1;
  }
  const allowedByOwner = scannedData.allowedData?.applied ?? [];

  const totalTranslations = scannedData.i18nWords.length;
  const translationsShown = Math.min(totalTranslations, TRANSLATION_LIMIT);

  return {
    projectName: scannedData.metadata.title || "ResuxJS Application",
    projectDescription: scannedData.metadata.description || "An application built with ResuxJS.",
    // First in the object, so no reader can take the fields below for findings.
    authority: {
      kind: "sample",
      authoritative: false,
      canAllowOrBlockABuild: false,
      statement: "A redacted sample of the project's text, written to give a reviewer context. It is not a scan result, a finding or an approval: nothing in it can allow or block a build, and the Halal report is the only verdict.",
    },
    routes: scannedData.routes,
    pages: scannedData.pages,
    components: scannedData.components,
    envNames: scannedData.envNames,
    dependencies: Object.keys(scannedData.dependencies),
    endpoints: scannedData.endpoints,
    translations: {
      shown: scannedData.i18nWords.slice(0, TRANSLATION_LIMIT),
      total: totalTranslations,
      notShown: totalTranslations - translationsShown,
    },
    files: filesSummary,
    evidenceCoverage: {
      authoritative: false,
      kind: "sample",
      fileExcerptLimit: FILE_EXCERPT_LIMIT,
      translationLimit: TRANSLATION_LIMIT,
      totalTranslations,
      filesListed: filesSummary.length,
      filesListedMoreThanOnce: [...entriesPerFile.values()].filter(count => count > 1).length,
      charactersShown: filesSummary.reduce((total, entry) => total + entry.excerpt.charactersShown, 0),
      charactersNotShown: filesSummary.reduce((total, entry) => total + entry.excerpt.charactersNotShown, 0),
      filesWithCharactersNotShown: filesSummary.filter(entry => entry.excerpt.charactersNotShown > 0).length,
      translationsShown,
      translationsNotShown: totalTranslations - translationsShown,
      // What the sample has nothing from at all. A path that was left out and a path that was read and found clean
      // both leave no trace in the fields above, and only this record tells them apart.
      pathsNotRead: {
        count: skips.length,
        byReason: skipsByReason,
        listed: skips.slice(0, SKIP_LIST_LIMIT),
        notListed: Math.max(0, skips.length - SKIP_LIST_LIMIT),
        note: "Every path here was left out of the content scan, so this sample has nothing from it. A path listed here was not read; it is not a path that was read and found clean.",
      },
      pathsAllowedByOwner: allowedByOwner.map(entry => ({ path: entry.path, reason: entry.reason })),
      neverInThisSample: NEVER_IN_THIS_SAMPLE,
    },
  };
}
