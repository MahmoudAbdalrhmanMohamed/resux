import { describe, expect, it } from "vitest";
import { analyzeHtml, formatAiDeliveryReport } from "../src/geo/delivery.js";

const page = (route: string, html: string) => analyzeHtml(route, html);
const text = "<main>Some real words on the page</main>";
const blank = "<main><div id=\"app\"></div></main>";

describe("resux:geo delivery report counts the pages a crawler sees empty", () => {
  it("names how many of the scanned pages carry no text in their HTML", () => {
    const report = formatAiDeliveryReport({
      rows: [page("/", text), page("/about", text), page("/spa", blank)],
      empty: 1,
    });
    expect(report).toContain("[resux:geo] 1 of 3 page(s) have no text in their HTML");
    expect(report).toContain("a crawler that does not run JavaScript sees them empty");
  });

  it("says every page carries text when none is empty", () => {
    const report = formatAiDeliveryReport({
      rows: [page("/", text), page("/about", text)],
      empty: 0,
    });
    expect(report).toContain("[resux:geo] 2 page(s), all carry text in their HTML.");
    expect(report).not.toContain("have no text");
  });

  it("counts a single empty page as one of one", () => {
    const report = formatAiDeliveryReport({ rows: [page("/", blank)], empty: 1 });
    expect(report).toContain("[resux:geo] 1 of 1 page(s) have no text in their HTML");
  });
});
