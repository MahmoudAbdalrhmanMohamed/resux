import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

/**
 * Output identity for the `sizes` parser, then its cost.
 *
 * `tests/fixtures/sizes-candidates.json` is a frozen table generated from the implementation on main before this
 * change (origin/main 19aab7f): every value was rendered through `renderApp` and the `Nw` descriptors read back out of
 * the srcset. It is data, not a second copy of the parser. The obvious oracle, the old regex pipeline run verbatim in
 * this file, would have put the backtracking pattern back into a scanned file: SonarCloud scans tests in this repo and
 * already reports S1523 and S4036 in test files, so a copy here would raise a fresh S8786 on new code and keep the
 * reliability gate red right after this change removed the last one from src.
 */

type Row = { sizes: string; widths: number[] };

const table = JSON.parse(
  readFileSync(new URL("./fixtures/sizes-candidates.json", import.meta.url), "utf8"),
) as { source: string; rows: Row[] };

function pageWithSizes(sizes: string) {
  return defineComponent({
    id: "sizes-parser-page",
    name: "SizesParserPage",
    file: "SizesParserPage.vue",
    handlers: [],
    async script() {
      // The value reaches the component the way a CMS field or a query parameter would: as page data.
      return { sizes };
    },
    template: [
      {
        type: "element",
        tag: "ResuxImg",
        attrs: [
          { kind: "static", name: "src", value: "/images/hero.jpg" },
          { kind: "static", name: "alt", value: "Hero" },
          { kind: "static", name: "densities", value: "1" },
          { kind: "dynamic", name: "sizes", value: "sizes", bindingId: "b0" },
        ],
        events: [],
        children: [],
      },
    ],
  });
}

const renderSizes = async (sizes: string): Promise<string> => {
  const result = await renderApp({
    page: pageWithSizes(sizes),
    route: { path: "/sizes", params: {}, query: {} },
  });
  return result.html;
};

/** The `Nw` descriptors the rendered srcset carries, in order. */
function renderedWidths(html: string): number[] {
  const srcset = /srcset="([^"]*)"/.exec(html)?.[1];
  if (!srcset) {
    return [];
  }
  return [...srcset.matchAll(/(\d+)w(?=[,\s"]|$)/g)].map((match) => Number(match[1]));
}

describe("the sizes parser matches what the regex matched", () => {
  it(`returns the same width candidates for all ${table.rows.length} frozen cases`, async () => {
    expect(table.rows.length).toBeGreaterThan(50);
    for (const row of table.rows) {
      const actual = renderedWidths(await renderSizes(row.sizes));
      expect(actual, `sizes=${JSON.stringify(row.sizes.slice(0, 40))}`).toEqual(row.widths);
    }
  }, 120_000);

  it("renders a 4000-digit sizes value without backtracking", async () => {
    const sizes = "1".repeat(4000);
    const started = performance.now();
    const html = await renderSizes(sizes);
    const elapsed = performance.now() - started;
    // The regex this replaced took 23.5 s on this input, and 3.0 s at 2000 digits. A linear scan is under a
    // millisecond. The bound is loose enough for a loaded CI runner and still far below the old cost.
    expect(elapsed).toBeLessThan(200);
    expect(renderedWidths(html)).toEqual([]);
  }, 20_000);
});
