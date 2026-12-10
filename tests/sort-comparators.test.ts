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

const files = [
  "src/cli.ts",
  "src/compiler/index.ts",
  "src/deploy/runtime-dependencies.ts",
  "src/runtime/index.ts",
];

describe("every flagged sort states its comparator", () => {
  it("leaves no bare sort() in the four files, and keeps all thirteen comparators", () => {
    let total = 0;
    for (const relative of files) {
      // windows-latest checks the repository out with CRLF, and the verbatim check is a text comparison.
      const source = readFileSync(
        new URL(`../${relative}`, import.meta.url),
        "utf8",
      ).replace(/\r\n/g, "\n");
      expect(source, `${relative} still sorts without a comparator`).not.toMatch(
        /\.sort\(\s*\)/,
      );
      expect(
        source.includes(COMPARATOR_BODY),
        `${relative} does not carry the code-unit comparator verbatim`,
      ).toBe(true);
      total += (source.match(/\.sort\(compareStrings\)/g) ?? []).length;
    }
    expect(total, "the thirteen comparator sites").toBe(13);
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
