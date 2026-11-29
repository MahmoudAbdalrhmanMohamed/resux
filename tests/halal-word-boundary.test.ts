import { describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

function status(text: string): string {
  return evaluateRules(
    { routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [], contentTexts: [{ file: "x", text }], endpoints: [] },
    { projectType: "website" },
  ).status;
}

describe("Halal Core word-bounded stems", () => {
  it.each(["Guariba", "Ribadeo", "Palazzina", "Zhodzina", "Whitman", "Bettingen", "Kleinbettingen", "ZINAPECUARO", "xzinax"])(
    "does not flag %s, a place or surname that only contains a stem",
    (text) => {
      expect(status(`"${text}"`)).toBe("allowed");
    },
  );

  it.each([
    "riba loans", "riba_loan", "riba-calculator", "RibaFinance", "ribaloans", "riba2", "r1ba", "r i b a",
    "online betting", "OnlineBetting", "onlinebetting", "sportsbetting", "betting site", "bettingtips",
    "zina app", "zinaapp", "zina dating", "hitman for hire", "hitmanforhire",
  ])("still flags %s", (text) => {
    expect(status(text)).not.toBe("allowed");
  });

  it("still flags a bare stem used as a word", () => {
    for (const text of ["riba", "zina", "betting", "hitman", "ZINA"]) {
      expect(status(text)).not.toBe("allowed");
    }
  });
});
