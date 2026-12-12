import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { placeNameLabels } from "../src/halal-core/rules/placeNameLabels.js";
import { checkGambling } from "../src/halal-core/rules/gamblingRules.js";
import { checkRiba } from "../src/halal-core/rules/financeRibaRules.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import type { ResuxHalalPolicy } from "../src/halal-core/config.js";

// The idea-store port failed its 1.11.0 build as haram_business at 95% confidence because its country/city fixture
// carries Casino (Australia), Baccarat and Betting (France), Jackpot and Roulette (United States) and Riba (Spain). An
// app cannot ship a country picker, and the words are place names in a list of locations rather than content about
// gambling, so a JSON file shaped like a list of names has its matching labels blanked before the two word-list
// categories are read. Prose is untouched: the same words in a sentence still block.

const matches = (value: string) => checkRiba(value).length > 0 || checkGambling(value).length > 0;

/** A country/city map of the shape the port ships, with the six flagged place names in it. */
function countries(): Record<string, string[]> {
  const data: Record<string, string[]> = {
    Australia: ["Sydney", "Melbourne", "Brisbane", "Perth", "Casino", "Adelaide", "Hobart"],
    France: ["Paris", "Lyon", "Marseille", "Baccarat", "Betting", "Nice", "Toulouse"],
    Spain: ["Madrid", "Barcelona", "Valencia", "Riba", "Seville", "Bilbao"],
    "United States": ["New York", "Chicago", "Austin", "Jackpot", "Roulette", "Denver", "Seattle"],
  };
  // A real picker carries hundreds of labels, which is part of what makes it a list rather than prose.
  for (let index = 0; index < 60; index += 1) {
    data[`Region ${index}`] = [`Town ${index}`, `Village ${index}`, `Hamlet ${index}`];
  }
  return data;
}

describe("a list of place names is not content about the words in it", () => {
  it("masks the six flagged place names and leaves the rest of the file alone", () => {
    const text = JSON.stringify(countries());
    const names = placeNameLabels(text, matches);
    expect(names).not.toBeNull();
    expect(names?.masked.sort()).toEqual(["Baccarat", "Betting", "Casino", "Jackpot", "Riba", "Roulette"]);
    expect(names?.text).toContain('"Sydney"');
    expect(names?.text).not.toContain('"Casino"');
    const parsed = JSON.parse(names?.text ?? "{}");
    expect(parsed.Australia).toEqual(["Sydney", "Melbourne", "Brisbane", "Perth", "", "Adelaide", "Hobart"]);
    expect(parsed.France).toEqual(["Paris", "Lyon", "Marseille", "", "", "Nice", "Toulouse"]);
    expect(parsed["United States"]).toEqual(["New York", "Chicago", "Austin", "", "", "Denver", "Seattle"]);
  });

  it("still blocks when the same words appear in a sentence", () => {
    const prose = JSON.stringify({ welcome: "Come to our casino, deposit now and play roulette" });
    expect(placeNameLabels(prose, matches)).toBeNull();
  });

  it("still blocks a list that is mostly matching labels", () => {
    const brands = {
      brands: ["Casino", "Jackpot", "Roulette", "Baccarat", "Betting", "Poker", "Sportsbook", "Wagering", "Lottery", "Slots"],
    };
    expect(placeNameLabels(JSON.stringify(brands), matches)).toBeNull();
  });

  it("leaves a short list alone, because a handful of labels is not evidence of a data file", () => {
    expect(placeNameLabels(JSON.stringify({ Australia: ["Casino"], France: ["Baccarat"] }), matches)).toBeNull();
  });

  it("masks a place name whose matching word is only one of its words", () => {
    // The port's list has "Riba de Ave" and "Ribas do Rio Pardo": the rule matches the word, and the label is a name.
    const data = countries();
    data.Portugal = ["Lisbon", "Porto", "Riba de Ave", "Praia do Ribatejo", "Sao Jose de Ribamar"];
    const names = placeNameLabels(JSON.stringify(data), matches);
    expect(names?.masked).toEqual(expect.arrayContaining(["Riba de Ave", "Riba"]));
    // "Sao Jose de Ribamar" and "Praia do Ribatejo" are names too, and no rule reads them as anything else, so they are
    // left exactly as they are.
    expect(names?.text).toContain('"Sao Jose de Ribamar"');
  });

  it("keeps masking when labels carry abbreviations, as the port's own list does", () => {
    const data = countries();
    data["United States"] = [...data["United States"], "St. Louis", "Fray Luis A. Beltran"];
    const names = placeNameLabels(JSON.stringify(data), matches);
    expect(names).not.toBeNull();
    expect(names?.masked.sort()).toEqual(["Baccarat", "Betting", "Casino", "Jackpot", "Riba", "Roulette"]);
  });

  it("does not touch a file that is not JSON", () => {
    expect(placeNameLabels("Casino, Baccarat, Betting", matches)).toBeNull();
  });
});

function scanned(text: string, file = "assets/countries.json") {
  return {
    routes: [], pages: [], components: [], metadata: {}, envNames: [],
    dependencies: {}, i18nWords: [], contentTexts: [{ file, text }], endpoints: [],
  };
}

// The port's own file, cut down to the countries that carry the flagged place names plus enough ordinary labels to be a
// list, with the spellings kept exactly: "Riba de Ave" is the case a rule keyed on whole labels would miss, "St. Louis"
// the case a rule keyed on clean labels would miss, and "Fray Luis A. Beltran" the case a length limit would miss.
const fixturePath = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "halal", "countries-sample.json");
const portFixture = readFileSync(fixturePath, "utf8");

describe("the port's own country list", () => {
  it("is a fixture that still carries the six flagged place names", () => {
    const labels = Object.values(JSON.parse(portFixture) as Record<string, string[]>).flat();
    for (const name of ["Casino", "Baccarat", "Betting", "Riba", "Jackpot", "Roulette"]) {
      expect(labels, `fixture still carries ${name}`).toContain(name);
    }
  });

  it("does not block the build", () => {
    const result = evaluateRules(scanned(portFixture, "assets/countries.json"), {} as ResuxHalalPolicy);
    expect(result.status).not.toBe("blocked");
    expect(result.reasons.join("\n")).not.toContain("gambling pattern");
    expect(result.reasons.join("\n")).not.toContain("riba pattern");
  });
});

describe("the scan a country picker goes through", () => {
  it("does not block a build over place names", () => {
    const result = evaluateRules(scanned(JSON.stringify(countries())), {} as ResuxHalalPolicy);
    expect(result.status).not.toBe("blocked");
    expect(result.reasons.join("\n")).not.toContain("gambling pattern");
    expect(result.reasons.join("\n")).not.toContain("riba pattern");
  });

  it("blocks the same file when a city label is replaced by gambling copy", () => {
    const data = countries();
    data.Australia = [...data.Australia.filter((city) => city !== "Casino"), "Online casino with real money deposits"];
    const result = evaluateRules(scanned(JSON.stringify(data)), {} as ResuxHalalPolicy);
    expect(result.status).toBe("blocked");
    expect(result.reasons.join("\n")).toContain("gambling pattern");
  });
});
