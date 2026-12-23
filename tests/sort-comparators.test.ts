import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { collectServerRuntimeDependencyNames } from "../src/deploy/runtime-dependencies.js";

/**
 * Sonar rule S2871 flagged thirteen `Array.prototype.sort()` calls with no comparator: eight in
 * `src/compiler/index.ts`, two in `src/cli.ts`, two in `src/runtime/index.ts` and one in
 * `src/deploy/runtime-dependencies.ts`. Every one of them sorts strings, and the default order was already
 * deterministic, so all thirteen are hardening rather than a behaviour change.
 *
 * The runtime entry moved out of `src/cli.ts` into `src/server/runtime.ts`, so the comparator and one of the CLI's two
 * sites live there now and `src/cli.ts` imports the comparator. The count of sites is unchanged.
 *
 * One site did change comparator: the prune's `removed` list in `src/deploy/runtime-dependencies.ts` sorts with
 * `comparePackageNames`, which names the locale, because Sonar asks for `localeCompare` there rather than code-unit
 * order. That list is only reported - the deploy targets ignore the returned array and the debug line joins it - so its
 * order never reaches generated output. `collectServerRuntimeDependencyNames` still sorts in code-unit order and is
 * asserted below.
 *
 * The comparator is code-unit order, written out. That matters twice: it is exactly what the default did, so
 * nothing downstream moves, and it is not `localeCompare`, which would make generated output and cache keys
 * depend on the host's ICU data.
 *
 * The static half below is the test that fails if a comparator is taken away, because the comparator is
 * behaviour-identical to the default and no behavioural test can see the difference. The ordering test pins the
 * order itself, so a comparator with different semantics, `localeCompare` in particular, fails here.
 */

/**
 * The comparator body, verbatim. Pinning the text rather than only its presence is what stops a later swap to
 * `localeCompare` from shipping green in the files no behavioural test reaches: the CLI, compiler and runtime sites
 * are only exercised through their output, and their output does not change under a locale-aware comparator on an
 * ASCII-only input.
 */
const COMPARATOR_BODY = [
  "const compareStrings = (a: string, b: string): number => {",
  "  if (a < b) return -1;",
  "  if (a > b) return 1;",
  "  return 0;",
  "};",
].join("\n");

/**
 * The files that define their own code-unit comparator. `src/cli.ts` is in the no-bare-sort list but not here: since the
 * runtime entry moved, it imports the comparator from `src/server/runtime.ts` rather than carrying a copy of it.
 */
const filesWithComparator = [
  "src/server/runtime.ts",
  "src/compiler/index.ts",
  "src/deploy/runtime-dependencies.ts",
  "src/runtime/index.ts",
];

/** Every file that sorts strings and must therefore name its comparator. */
const filesThatSort = ["src/cli.ts", ...filesWithComparator];

// windows-latest checks the repository out with CRLF, and the verbatim check is a text comparison.
function readSource(relative: string): string {
  return readFileSync(new URL(`../${relative}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
}

describe("every flagged sort states its comparator", () => {
  it("leaves no bare sort() in the five files, and keeps all eighteen comparator sites", () => {
    let total = 0;
    for (const relative of filesThatSort) {
      const source = readSource(relative);
      expect(source, `${relative} still sorts without a comparator`).not.toMatch(
        /\.sort\(\s*\)/,
      );
      total += (source.match(/\.sort\(compareStrings\)/g) ?? []).length;
    }
    for (const relative of filesWithComparator) {
      expect(
        readSource(relative).includes(COMPARATOR_BODY),
        `${relative} does not carry the code-unit comparator verbatim`,
      ).toBe(true);
    }
    // Thirteen when this test was written. Two more arrived with the deploy walk that follows a framework subpath's
    // imports (src/deploy/runtime-dependencies.ts): the subpath list and the package list it keeps are both sorted with
    // the same comparator, so the count moves with a change that sorts a new list.
    //
    // Two more arrived with the unknown-name gates in src/compiler/index.ts: the layout message sorts the names it
    // lists and the middleware message does the same, so a reader is given them in one order rather than in whatever
    // order discovery produced. Both are message-only, which is why the comparator is code-unit order like the rest.
    //
    // The nineteenth arrived with the case-folded island scan: discoverIslandRoots sorts the folders it found, so the
    // duplicate-name error names the same two files in the same order on every machine rather than in readdir order.
    // The island test that expects "islands/Vue/Counter.vue and islands/vue/Counter.vue" is what fails if that sort
    // goes away on a filesystem that lists `vue` first.
    expect(total, "the nineteen comparator sites").toBe(19);
  });

  it("sorts the pruned package list with a named locale", () => {
    const source = readSource("src/deploy/runtime-dependencies.ts");
    // Sonar asks for localeCompare on this list rather than code-unit order, and the locale is named so the order
    // cannot change with the machine the build runs on.
    expect(source).toContain("return left.localeCompare(right, \"en\");");
    expect(source).toContain("return removed.sort(comparePackageNames);");
    expect(source).not.toContain("return removed.sort(compareStrings);");
  });

  it("keeps code-unit order for names that differ only in case", async () => {
    const root = path.join(
      os.tmpdir(),
      `resux-sort-order-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    );
    await mkdir(root, { recursive: true });
    await writeFile(
      path.join(root, "server.mjs"),
      [
        'import zebra from "Zebra-runtime";',
        'import apple from "apple-runtime";',
        'import beta from "Beta-runtime";',
        "export { zebra, apple, beta };",
        "",
      ].join("\n"),
      "utf8",
    );

    // Code-unit order puts every upper-case initial before every lower-case one. A locale-aware comparator would
    // return apple, Beta, Zebra instead, so this assertion is what catches that swap.
    await expect(collectServerRuntimeDependencyNames(root)).resolves.toEqual([
      "Beta-runtime",
      "Zebra-runtime",
      "apple-runtime",
    ]);
  });
});
