import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
import {
  defineComponent,
  getClientRuntimeSource,
  renderApp,
} from "resuxjs/runtime";

/**
 * Output identity for the `sizes` parser on both copies, then its cost.
 *
 * `tests/fixtures/sizes-candidates.json` is a frozen table generated from the implementation on main before this
 * change (origin/main 19aab7f): every value was rendered through `renderApp` and the `Nw` descriptors read back out of
 * the srcset. It is data, not a second copy of the parser. The obvious oracle, the old regex pipeline run verbatim in
 * this file, would have put the backtracking pattern back into a scanned file: SonarCloud scans tests in this
 * repository and already reports S1523 and S4036 in test files, so a copy here would raise a fresh S8786 on new code.
 *
 * The client runtime is a separate hand-written copy of the same parser (src/runtime/client-source/part-09.ts), and it
 * is compared against the same table, so a change to one copy that the other does not share fails this suite.
 */

type Row = { sizes: string; widths: number[] };

const table = JSON.parse(
  readFileSync(
    new URL("./fixtures/sizes-candidates.json", import.meta.url),
    "utf8",
  ),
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
  return [...srcset.matchAll(/(\d+)w(?=[,\s"]|$)/g)].map((match) =>
    Number(match[1]),
  );
}

/**
 * Runs a body inside the client runtime the browser actually receives: `getClientRuntimeSource()` is the exact string
 * written to `.resux/client/runtime-client.mjs`, so this measures the shipped copy rather than a copy of it. The
 * source rewrites are the same ones tests/helpers/client-engine-probe.ts uses.
 */
async function runInClientRuntime<T>(body: string): Promise<T> {
  const window = new Window({ url: "http://localhost/" });
  try {
    const source = getClientRuntimeSource()
      .replaceAll("import.meta", "({env:{DEV:false}})")
      .replace(/^export \{[^}]*\};?\s*$/gm, "")
      .replace(/^export (?=(async )?(function|const|let|var|class))/gm, "");
    window.eval(source);
    return window.eval(`(() => { ${body} })()`) as T;
  } finally {
    await window.happyDOM.close();
  }
}

/**
 * The variant table covers what the base table cannot: the same values under other densities, and with a width set, where
 * the expansion and the width cap change the candidates. Same provenance as the base table, generated from origin/main
 * at 19aab7f.
 *
 * One column, not two. The table used to carry a server column and a client column, and they agreed on every row, so the
 * client column added nothing except a second place for the two copies to drift apart quietly. Each row now carries the
 * widths main produced, and both the server render and the client runtime are asserted against it, the same shape as the
 * base table.
 *
 * Both sides parse a density list the same way, through parseImageNumberList on the server and
 * parseClientImageNumberList in the client, and both round each density there. The client call below goes through that
 * parser rather than handing the raw list to resolveClientImageWidthsFromSizes, because handing it the raw list is not
 * something the runtime does: it turns "1,1.5,3" into 1, 2, 3 first, and 24 at density 2 is 48 on both sides.
 */
type VariantRow = {
  sizes: string;
  densities: string;
  width?: number;
  widths: number[];
};

const variants = JSON.parse(
  readFileSync(
    new URL("./fixtures/sizes-candidates-variants.json", import.meta.url),
    "utf8",
  ),
) as { source: string; rows: VariantRow[] };

function pageWithVariant(row: VariantRow) {
  const attrs: {
    kind: string;
    name: string;
    value: string;
    bindingId?: string;
  }[] = [
    { kind: "static", name: "src", value: "/images/hero.jpg" },
    { kind: "static", name: "alt", value: "Hero" },
    { kind: "dynamic", name: "densities", value: "densities", bindingId: "b1" },
    { kind: "dynamic", name: "sizes", value: "sizes", bindingId: "b0" },
  ];
  if (row.width !== undefined) {
    attrs.push({
      kind: "dynamic",
      name: "width",
      value: "width",
      bindingId: "b2",
    });
  }
  return defineComponent({
    id: "sizes-variant-page",
    name: "SizesVariantPage",
    file: "SizesVariantPage.vue",
    handlers: [],
    async script() {
      return { sizes: row.sizes, densities: row.densities, width: row.width };
    },
    template: [
      { type: "element", tag: "ResuxImg", attrs, events: [], children: [] },
    ],
  });
}

describe("the sizes parser matches what the regex matched", () => {
  it(`returns the same width candidates for all ${table.rows.length} frozen cases on the server`, async () => {
    expect(table.rows.length).toBeGreaterThan(50);
    for (const row of table.rows) {
      const actual = renderedWidths(await renderSizes(row.sizes));
      expect(actual, `sizes=${JSON.stringify(row.sizes.slice(0, 40))}`).toEqual(
        row.widths,
      );
    }
  }, 120_000);

  it(`returns the same width candidates for all ${table.rows.length} frozen cases in the client runtime`, async () => {
    const sizes = JSON.stringify(table.rows.map((row) => row.sizes));
    const actual = await runInClientRuntime<number[][]>(`
      const sizesList = ${sizes};
      return sizesList.map((value) => {
        const widths = resolveClientImageWidthsFromSizes(value, [1], undefined);
        return Array.isArray(widths) ? widths : [];
      });
    `);
    expect(actual.length).toBe(table.rows.length);
    for (const [index, row] of table.rows.entries()) {
      expect(
        actual[index],
        `sizes=${JSON.stringify(row.sizes.slice(0, 40))}`,
      ).toEqual(row.widths);
    }
  }, 120_000);

  it(`returns the same width candidates under other densities and with a width set for all ${variants.rows.length} variant cases`, async () => {
    for (const row of variants.rows) {
      const result = await renderApp({
        page: pageWithVariant(row),
        route: { path: "/variants", params: {}, query: {} },
      });
      const label = `sizes=${JSON.stringify(row.sizes.slice(0, 24))} densities=${row.densities} width=${row.width ?? "none"}`;
      expect(renderedWidths(result.html), label).toEqual(row.widths);
    }

    const payload = JSON.stringify(
      variants.rows.map((row) => [row.sizes, row.densities, row.width ?? null]),
    );
    const clientWidths = await runInClientRuntime<number[][]>(`
      const rows = ${payload};
      return rows.map(([sizes, densities, width]) => {
        const list = parseClientImageNumberList(densities) || [1];
        const widths = resolveClientImageWidthsFromSizes(sizes, list, width === null ? undefined : width);
        return Array.isArray(widths) ? widths : [];
      });
    `);
    for (const [index, row] of variants.rows.entries()) {
      const label = `sizes=${JSON.stringify(row.sizes.slice(0, 24))} densities=${row.densities} width=${row.width ?? "none"}`;
      expect(clientWidths[index], label).toEqual(row.widths);
    }
  }, 60_000);

  it("ships the scan in the client source the browser receives", async () => {
    const source = getClientRuntimeSource();
    // The client copy is the one a test cannot import, so pin that the served text carries it.
    expect(source).toContain("function lastClientSizeDescriptor(");
    expect(source).toContain("readClientSizeNumberBefore(");
  });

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

  it("parses a 4000-digit sizes value without backtracking in the client runtime", async () => {
    const timings = await runInClientRuntime<
      { digits: number; ms: number; widths: number[] }[]
    >(`
      return [250, 500, 1000, 2000, 4000].map((digits) => {
        const value = "1".repeat(digits);
        const started = Date.now();
        const widths = resolveClientImageWidthsFromSizes(value, [1], undefined);
        return { digits, ms: Date.now() - started, widths: Array.isArray(widths) ? widths : [] };
      });
    `);
    // The client regex this replaced took 48 ms at 500 digits, 3.0 s at 2000 and 23.9 s at 4000 on this machine.
    for (const entry of timings) {
      expect(entry.ms, `digits=${entry.digits}`).toBeLessThan(200);
      expect(entry.widths, `digits=${entry.digits}`).toEqual([]);
    }
  }, 20_000);
});
