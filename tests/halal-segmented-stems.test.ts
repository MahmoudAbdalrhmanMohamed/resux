import { describe, expect, it } from "vitest";
import { findSegmentedStems, checkSegmentedStems } from "../src/halal-core/rules/segmentedStems.js";
import { withVariants } from "../src/halal-core/rules/scanVariants.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import type { ResuxHalalPolicy } from "../src/halal-core/config.js";

function scanned(patch: Partial<{
  routes: string[];
  metadata: { title?: string; description?: string };
  contentTexts: Array<{ file: string; text: string }>;
}>) {
  return {
    routes: [], pages: [], components: [], metadata: {}, envNames: [],
    dependencies: {}, i18nWords: [], contentTexts: [], endpoints: [], ...patch,
  };
}

describe("findSegmentedStems", () => {
  it("flags stems glued to ordinary words", () => {
    expect(findSegmentedStems("best ribamortgage deals")).toEqual([{ token: "ribamortgage", stem: "riba" }]);
    expect(findSegmentedStems("best ribadeals online")).toEqual([{ token: "ribadeals", stem: "riba" }]);
    expect(findSegmentedStems("the bettingexpert picks")).toEqual([{ token: "bettingexpert", stem: "betting" }]);
    expect(findSegmentedStems("hitmanonline service")).toEqual([{ token: "hitmanonline", stem: "hitman" }]);
    expect(findSegmentedStems("a zinadating profile")).toEqual([{ token: "zinadating", stem: "zina" }]);
  });

  it("flags three-piece compounds and repeated tokens once", () => {
    const findings = findSegmentedStems("ribaloansonline ribaloansonline");
    expect(findings).toEqual([{ token: "ribaloansonline", stem: "riba" }]);
  });

  it("keeps place names and ordinary words clean", () => {
    for (const clean of ["Guariba", "Palazzina", "whitman", "abetting", "azina", "ZINAPECUARO", "ribavirin", "Bettingen", "riband", "essex", "online", "mortgage", "expert"]) {
      expect(findSegmentedStems(clean), clean).toEqual([]);
    }
  });

  it("ignores the bare stem, already covered by the bounded rules", () => {
    expect(findSegmentedStems("riba zina betting hitman")).toEqual([]);
  });

  it("does not skip a complete match after the old input cap", () => {
    const text = "neutral ".repeat(250_001) + "bettingexpert";
    expect(findSegmentedStems(text)).toEqual([{ token: "bettingexpert", stem: "betting" }]);
  });

  it("checks a whole compound longer than the old token cap", () => {
    const token = "market".repeat(8) + "bettingexpert";
    expect(findSegmentedStems(token)).toEqual([{ token, stem: "betting" }]);
    expect(findSegmentedStems(`${token}q`)).toEqual([]);
  });

  it("handles degenerate large input without blowup", () => {
    const text = "ribamortgage ".repeat(15000); // ~195 KB
    const findings = findSegmentedStems(text);
    expect(findings).toEqual([{ token: "ribamortgage", stem: "riba" }]);
  }, 15000);
});

describe("checkSegmentedStems through variant normalization", () => {
  it("catches leetspeak-glued compounds", () => {
    const checkSegmented = withVariants(checkSegmentedStems);
    expect(checkSegmented("r1b4m0rtg4ge")).toContain("ribamortgage");
  });
});

describe("evaluateRules with segmented stems", () => {
  it("blocks content with a glued riba compound", () => {
    const result = evaluateRules(scanned({ contentTexts: [{ file: "pages/index.vue", text: "best ribamortgage deals" }] }), {} as ResuxHalalPolicy);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toContain('"riba" stem');
  });

  it("blocks a glued gambling compound in content and routes", () => {
    const viaContent = evaluateRules(scanned({ contentTexts: [{ file: "a.vue", text: "bettingexpert picks" }] }), {} as ResuxHalalPolicy);
    expect(viaContent.status).toBe("blocked");
    const viaRoute = evaluateRules(scanned({ routes: ["/bettingexpert"] }), {} as ResuxHalalPolicy);
    expect(viaRoute.status).toBe("blocked");
  });

  it("blocks a glued zina compound in the page title", () => {
    const result = evaluateRules(scanned({ metadata: { title: "my zinadating app" } }), {} as ResuxHalalPolicy);
    expect(result.status).toBe("blocked");
  });

  it("marks a glued hitman compound review-required, matching the violence category", () => {
    const result = evaluateRules(scanned({ contentTexts: [{ file: "a.vue", text: "hire a hitmanonline today" }] }), {} as ResuxHalalPolicy);
    expect(result.status).toBe("review_required");
  });

  it("stays clean on ordinary words and place names", () => {
    const result = evaluateRules(scanned({ contentTexts: [{ file: "a.vue", text: "Guariba whitman abetting online mortgage expert" }] }), {} as ResuxHalalPolicy);
    expect(result.status).toBe("allowed");
  });

  it("can be switched off with halalAI.scanSegmentedStems: false", () => {
    // ribadeals is glued from words no affix list names, so only this pass catches it.
    const result = evaluateRules(scanned({ contentTexts: [{ file: "a.vue", text: "best ribadeals online" }] }), {
      halalAI: { scanSegmentedStems: false },
    } as ResuxHalalPolicy);
    expect(result.status).toBe("allowed");
  });
});
