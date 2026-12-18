import { expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { formatTerminalReport } from "../src/halal-core/report/formatTerminalReport.js";

function blockedOutput(file: string) {
  const verdict = evaluateRules({
    routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [], endpoints: [],
    contentTexts: [{ file, text: '["Casino","Giza"]' }],
  }, { projectName: "data-guidance" });
  expect(verdict.status).toBe("blocked");
  return formatTerminalReport(verdict);
}

it("names the root file and entry keys for an owner-reviewed data false positive", () => {
  const report = blockedOutput("public/assets/countries.json");
  expect(report).toContain("public/assets/countries.json");
  expect(report).toContain("resux.halal-allow.json at the project root");
  expect(report).toContain('"files"');
  expect(report).toContain('"path", "sha256", and "reason"');
});

it("does not offer the data-file route for a source file", () => {
  expect(blockedOutput("pages/cities.vue")).not.toContain("resux.halal-allow.json");
});
