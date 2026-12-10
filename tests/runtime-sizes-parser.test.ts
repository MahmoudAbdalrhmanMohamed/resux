import { describe, expect, it } from "vitest";
import { defineComponent, renderApp } from "resuxjs/runtime";

/**
 * The `sizes` parser is checked for output identity against the regex implementation it replaced, then for cost.
 *
 * `referenceCandidates` below is the old pipeline verbatim: `/([0-9]*\.?[0-9]+)\s*(px|vw)\b/g` per descriptor, last
 * match wins, `vw` expanded over the runtime's viewport widths, then the same normalize step the runtime applies.
 */

const RESPONSIVE_VIEWPORT_WIDTHS = [320, 640, 768, 1024, 1280, 1536, 1920, 2560];

function referenceCandidates(sizes: string): number[] {
  const descriptors = sizes
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const baseWidths: number[] = [];
  for (const descriptor of descriptors) {
    const match = [...descriptor.matchAll(/([0-9]*\.?[0-9]+)\s*(px|vw)\b/g)].pop();
    if (!match) {
      continue;
    }
    const value = Number(match[1]);
    if (!Number.isFinite(value) || value <= 0) {
      continue;
    }
    if (match[2] === "px") {
      baseWidths.push(Math.round(value));
      continue;
    }
    for (const viewportWidth of RESPONSIVE_VIEWPORT_WIDTHS) {
      baseWidths.push(Math.round((viewportWidth * value) / 100));
    }
  }
  const normalized = [...new Set(baseWidths
    .map((entry) => Number(entry))
    .filter((entry) => Number.isFinite(entry) && entry > 0)
    .map((entry) => Math.min(8192, Math.max(1, Math.round(entry)))))].sort((left, right) => left - right);
  const compacted: number[] = [];
  for (const width of normalized) {
    const previous = compacted[compacted.length - 1];
    if (previous === undefined || width - previous >= 24) {
      compacted.push(width);
    }
  }
  return compacted;
}

const digits = (count: number) => "1".repeat(count);

// Well-formed values in the shape the deployment guide and the component docs describe, the shapes the runtime
// accepted before, and the malformed shapes that made the old pattern backtrack. The digit runs stop at 250 here
// because the reference below is the slow implementation; the 4000-digit case is measured on its own in the second
// test, where the reference is not run.
const corpus: string[] = [
  "",
  " ",
  ",",
  "px",
  "vw",
  "100vw",
  "100 px",
  "100\tpx",
  "100\npx",
  "100\u00a0px",
  "100\t\tvw",
  "100 vw",
  ".5px",
  "0.5px",
  "1px",
  "12px",
  "23px",
  "24px",
  "1.5px",
  "12.34px",
  "1.5vw",
  "0.0001vw",
  "(min-width: 1280px) 960px, 100vw",
  "(min-width: 768px) 50vw, (min-width: 1024px) 33vw, 100vw",
  "calc(100vw - 20px)",
  "100px 200px",
  "100px, 200px",
  "100vw 200px 300vw",
  "100PX",
  "100VW",
  "12pX",
  "1e3px",
  "1.2.3px",
  "12.34.56px",
  "1.5.6.7.8px",
  "....px",
  "abc12px",
  "12pxabc",
  "12px_abc",
  "12px-abc",
  "0px",
  "-5px",
  "999999px",
  "10000px",
  "1000000vw",
  "1px, 24px",
  "10vw, 20vw",
  "1.5px 2.5px",
  "12  px",
  "\t12px",
  "12px,",
  ",12px",
  "1,2,3,4,5",
  "\uff11\uff12px",
  "100px" + digits(300),
  digits(300) + " 100px",
  digits(250),
  digits(250) + "x",
  digits(250) + " v",
  digits(250) + "px",
];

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

const renderSizes = async (sizes: string) => {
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
  it(`returns the same width candidates for all ${corpus.length} corpus entries`, async () => {
    for (const sizes of corpus) {
      // An empty or whitespace-only value never reaches the parser: the runtime treats it as no sizes at all.
      const expected = sizes.trim() ? referenceCandidates(sizes) : [];
      const actual = renderedWidths(await renderSizes(sizes));
      expect(actual, `sizes=${JSON.stringify(sizes.slice(0, 40))}`).toEqual(expected);
    }
  }, 120_000);

  it("renders a 4000-digit sizes value without backtracking", async () => {
    const sizes = digits(4000);
    const started = performance.now();
    const html = await renderSizes(sizes);
    const elapsed = performance.now() - started;
    // The regex this replaced took 23.5 s on this input, and 3.0 s at 2000 digits. A linear scan is under a
    // millisecond. The bound is loose enough for a loaded CI runner and still far below the old cost.
    expect(elapsed).toBeLessThan(200);
    expect(renderedWidths(html)).toEqual([]);
  }, 20_000);
});
