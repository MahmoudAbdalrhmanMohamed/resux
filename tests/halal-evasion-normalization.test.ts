import { describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import {
  collapseLetterSpacing,
  decodeEntities,
  foldStringConcatenation,
  normalizeText,
  scanVariants,
  undoLeetspeak,
} from "../src/halal-core/rules/scanVariants.js";

function scan(text: string, file = "src/pages/index.vue") {
  return evaluateRules(
    {
      routes: [],
      pages: [],
      components: [],
      metadata: {},
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: [{ file, text }],
      endpoints: [],
    },
    { projectName: "evasion-test" },
  );
}

describe("halal scanner text normalization helpers", () => {
  it("decodes numeric, hex and common named HTML entities", () => {
    expect(decodeEntities("b&#97;cc&#x61;rat &amp; &lt;b&gt;")).toBe("baccarat & <b>");
    expect(decodeEntities("&amp;#97;")).toBe("a");
    expect(decodeEntities("&#0; &#99999999; &unknownthing;")).toBe("&#0; &#99999999; &unknownthing;");
  });

  it("folds string concatenation and array joins into one literal", () => {
    expect(foldStringConcatenation(`const a = "Bacc" + "arat";`)).toContain("Baccarat");
    expect(foldStringConcatenation("const a = 'ca' + 'si' + 'no';")).toContain("casino");
    expect(foldStringConcatenation("const a = `ca` +\n `sino`;")).toContain("casino");
    expect(foldStringConcatenation(`const a = ["ca", "si", "no"].join("");`)).toContain("casino");
    expect(foldStringConcatenation(`const a = "ca".concat("sino");`)).toContain("casino");
  });

  it("strips invisible characters, diacritics, tatweel and lookalike letters", () => {
    expect(normalizeText("ba\u200Bcc\u00ADarat")).toBe("baccarat");
    expect(normalizeText("b\u00E4cc\u00E4r\u00E4t")).toBe("baccarat");
    expect(normalizeText("\u0412\u0430ccarat")).toBe("baccarat");
    expect(normalizeText("\u03BF\u03BDline c\u0430sino")).toContain("casino");
    expect(normalizeText("ك\u0640ا\u0640ز\u0640ي\u0640ن\u0640و")).toBe("كازينو");
    expect(normalizeText("\uFF42\uFF45\uFF54\uFF54\uFF49\uFF4E\uFF47")).toBe("betting");
  });

  it("undoes leetspeak only inside tokens that mix letters and symbols", () => {
    expect(undoLeetspeak("c4sino b3tting")).toBe("casino betting");
    expect(undoLeetspeak("2024 100 3.14 h264")).toBe("2024 100 3.14 h26a");
    expect(undoLeetspeak("v1.2.3")).toBe("v1.2.3");
  });

  it("collapses letter spacing", () => {
    expect(collapseLetterSpacing("b a c c a r a t tables")).toBe("baccarat tables");
    expect(collapseLetterSpacing("c.a.s.i.n.o royale")).toBe("casino royale");
    expect(collapseLetterSpacing("a b c")).toBe("a b c");
  });

  it("always keeps the original text as a variant", () => {
    const text = "Plain text";
    expect(scanVariants(text)).toContain(text);
  });

  it("does not blow up on very large input, and does not truncate it", () => {
    const big = "a".repeat(3_000_000);
    // The variants used to be cut at 2,000,000 characters, so padding a file with harmless bytes pushed written text
    // past the end of the scan. They now cover the whole input.
    expect(scanVariants(big).every((variant) => variant.length === big.length)).toBe(true);
  });
});

describe("halal scanner catches trivial gambling evasions", () => {
  const evasions: Array<[string, string]> = [
    ["plain control", "Play baccarat online with real money"],
    ["letter spacing", "B a c c a r a t - real money tables"],
    ["dotted letters", "c.a.s.i.n.o royale, deposit now"],
    ["cyrillic lookalike", "\u0412\u0430ccarat online real money tables"],
    ["greek lookalike", "baccar\u03B1t online real money tables"],
    ["numeric entity", "b&#97;ccarat real money tables"],
    ["hex entity", "b&#x61;ccarat real money tables"],
    ["zero-width space", "ba\u200Bccarat real money tables, place your bets"],
    ["soft hyphen", "bacc\u00ADarat real money tables"],
    ["combining marks", "b\u00E4cc\u00E4r\u00E4t real money tables"],
    ["fullwidth letters", "\uFF43\uFF41\uFF53\uFF49\uFF4E\uFF4F royale"],
    ["leetspeak casino", "c4sino royale, win cash"],
    ["leetspeak betting", "b3tting odds today, stake money on football"],
    ["string concat double quotes", `const title = "Bacc" + "arat Rouge online";`],
    ["string concat single quotes", "const title = 'ca' + 'si' + 'no';"],
    ["string concat template", "const title = `jack` + `pot`;"],
    ["array join", `const title = ['ca','si','no'].join('');`],
    ["concat method", `const title = "black".concat("jack");`],
    ["wagering term", "Wagering requirements apply to every bonus"],
    ["arabic gambling", "العب القمار اونلاين بالفلوس الحقيقية"],
    ["arabic casino with tatweel", "كـازيـنـو اونلاين"],
    ["arabic casino with harakat", "كَازِينُو اونلاين"],
  ];

  for (const [label, text] of evasions) {
    it(`blocks: ${label}`, () => {
      const report = scan(text);
      expect(report.status).toBe("blocked");
      expect(report.reasons.join(" ")).toMatch(/gambling pattern/);
    });
  }
});

describe("halal scanner catches the same evasions in other categories", () => {
  const cases: Array<[string, string, RegExp]> = [
    ["adult split literal", `const t = "porno" + "graphy";`, /adult\/sexual pattern/],
    ["adult leetspeak", "p0rnography portal", /adult\/sexual pattern/],
    ["adult entity", "p&#111;rnography portal", /adult\/sexual pattern/],
    ["adult spaced", "o n l y f a n s clone", /adult\/sexual pattern/],
    ["riba split", `const t = "payday" + " loan";`, /riba pattern/],
    ["malware zero width", "key\u200Blogger for sale", /cyber abuse\/malware pattern/],
    ["malware split join", `const t = ["ransom","ware"].join("");`, /cyber abuse\/malware pattern/],
  ];

  for (const [label, text, reason] of cases) {
    it(`blocks: ${label}`, () => {
      const report = scan(text);
      expect(report.status).toBe("blocked");
      expect(report.reasons.join(" ")).toMatch(reason);
    });
  }
});

describe("normalization does not create false positives on ordinary content", () => {
  const benign = [
    "Version 2.0.4 build 8812, H264 video, mp4 and webm, id a1b2c3, COVID19 note",
    "Order #4521: 3 items, total $59.99, ship by 2026-11-28",
    "I A M here. U.S.A. and e.g. i.e. are abbreviations",
    "const classes = 'px-4 py-2 text-sm font-bold';",
    "export default { name: 'ProductCard', props: ['title', 'price'] }",
    "عطر للجنسين بسعر مناسب، شحن لكل المحافظات",
    "Handmade candles and soaps, free delivery over 500 EGP",
  ];

  for (const text of benign) {
    it(`allows: ${text.slice(0, 40)}`, () => {
      expect(scan(text).status).toBe("allowed");
    });
  }
});
