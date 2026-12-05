import { describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { checkScamFraud } from "../src/halal-core/rules/scamFraudRules.js";

function status(text: string, file = "x"): string {
  return evaluateRules(
    { routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [], contentTexts: [{ file, text }], endpoints: [] },
    { projectType: "website" },
  ).status;
}

// Excerpt of Font Awesome Free's all.min.css: the icon class names that contain the letters "dumps".
const FA_EXCERPT = '.fa-minimize{--fa:"\\f78c"}.fa-dumpster{--fa:"\\f793"}.fa-dumpster-fire{--fa:"\\f794"}.fa-ear-deaf{--fa:"\\f2a4"}';

describe("scam rule for card dumps is word-bounded", () => {
  it("does not flag the dumpster icon class names", () => {
    expect(checkScamFraud(FA_EXCERPT)).toEqual([]);
    expect(status(FA_EXCERPT, ".output/public/__resux/assets/all.css")).toBe("allowed");
    for (const text of ["dumpster", "dumpsters", ".fa-dumpster-fire", "Dumpster rental", "dumpsite"]) {
      expect(status(text)).toBe("allowed");
    }
  });

  it.each([
    "dumps", "Dumps", "DUMPS", "buy dumps", "card dumps", "card-dumps", "card_dumps", "CardDumps", "carddumps",
    "cvv dumps", "bank dumps", "dumps shop", "dumps-shop", "dumpsshop", "dumps_market", "DumpsStore", "dumps for sale",
    "d u m p s", "dump5", "dumps.com", "fresh dumps+pin", "ATM dumps", "track2 dumps",
  ])("still flags %s", (text) => {
    expect(status(text)).not.toBe("allowed");
  });

  it("still flags the term in CSS content, HTML and attributes", () => {
    expect(status('.shop::before{content:"Buy card dumps here"}', ".output/public/a.css")).not.toBe("allowed");
    expect(status('<a class="x">cheap cvv dumps</a>', ".output/public/index.html")).not.toBe("allowed");
    expect(status('<a href="/dumps-shop">go</a>')).not.toBe("allowed");
  });
});
