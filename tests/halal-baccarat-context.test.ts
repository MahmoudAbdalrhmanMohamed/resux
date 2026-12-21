import { describe, expect, it } from "vitest";
import { checkGambling } from "../src/halal-core/rules/gamblingRules.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

function scan(text: string, metadata: { title?: string; description?: string } = {}) {
  return evaluateRules(
    { routes: [], pages: [], components: [], metadata, envNames: [], dependencies: {}, i18nWords: [], contentTexts: [{ file: "pages/index.vue", text }], endpoints: [] },
    { projectName: "baccarat-context" },
  );
}

describe("baccarat is judged by meaning", () => {
  const benign = [
    "Baccarat Rouge 540 Extrait de Parfum, a unisex fragrance",
    "Perfume list: Oud Wood, Baccarat Rouge 540, Aventus, Sauvage",
    "عطر باكارات روج 540 للجنسين",
    "Baccarat crystal vase, hand cut, gift box",
    "Maison Baccarat chandelier and stemware collection",
    `const name = "Bacc" + "arat Rouge 540"; // perfume`,
    "B a c c a r a t Rouge 540 eau de parfum",
  ];
  for (const text of benign) {
    it(`allows: ${text.slice(0, 48)}`, () => {
      expect(scan(text).status).toBe("allowed");
    });
  }

  it("allows a benign neighbour the window would otherwise cut in half", () => {
    // "Baccarat" is 8 characters and the window reaches 80 past it, so a word starting at 85 is read as "perfum" and
    // the page is blocked for saying what it means. The window now stops at a word boundary.
    const filler = " x".repeat(38) + " ";
    const text = `Baccarat${filler}perfume collection, hand blown`;
    expect(scan(text).status).toBe("allowed");
  });

  it("does not reach a benign word parked inside a long unbroken run", () => {
    // The edge may travel to finish a word, but not forever: an unbroken run with a perfume word buried in it must not
    // allow a page whose baccarat has no signal word, or the allowance is a page's to manufacture. The window edge is at
    // 88, the word starts at 185, and the cap stops the edge at 128, so the word stays out; without the cap the edge
    // runs to the end of the run and the page is allowed. Measured: allowed on the uncapped head, blocked with the cap.
    //
    // The run is 100 characters and not 500 on purpose. withVariants re-runs the rule over normalized variants of the
    // text, and from a few hundred characters of run one of those variants loses the neighbour: a 500-character run is
    // blocked with or without the cap, so it cannot guard the cap. This shape is the one where the cap decides, and the
    // reason is checked so an unrelated rule cannot satisfy the assertion.
    const buried = "p".repeat(100) + "perfume" + "p".repeat(20);
    const text = `Baccarat${" x".repeat(38)} ${buried}`;
    const report = scan(text);
    expect(report.status).not.toBe("allowed");
    expect(report.reasons.join(" ")).toContain("gambling");
  });

  const violations = [
    "Play baccarat online and win real money",
    "Baccarat tables, deposit and play",
    "Live baccarat",
    "Baccarat",
    "Baccarat perfume? No: join our baccarat casino and place your bets",
    "Baccarat Rouge 540 perfume giveaway. Also: play baccarat online for cash",
    "العب باكارات اونلاين",
    "Bacc" + "arat live dealer, bonus on first deposit",
    "b\u0430ccarat tables, real money",
    "ba\u200Bccarat bets odds",
  ];
  for (const text of violations) {
    it(`blocks: ${text.slice(0, 48)}`, () => {
      expect(scan(text).status).toBe("blocked");
    });
  }

  it("keeps every other gambling word a hard block, even next to perfume words", () => {
    expect(scan("Casino Royale perfume collection").status).toBe("blocked");
    expect(scan("Roulette fragrance").status).toBe("blocked");
    expect(checkGambling("jackpot perfume")).toContain("jackpot");
  });

  it("does not let a fragrance word hide a gambling title", () => {
    expect(scan("Baccarat Rouge 540 perfume", { title: "Online baccarat casino" }).status).toBe("blocked");
  });
});
