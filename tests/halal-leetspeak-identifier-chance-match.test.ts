import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard, printBuiltOutputHitLocations } from "../src/halal-core/build-output-guard.js";

// A hit that only a normalisation produces, inside a run of identifier characters, is review_required rather than
// excused. A minifier's name and a name someone composed to slip a term past the scanner are the same artifact - neither
// is text anybody wrote in a form the scanner can see - so a rule that excuses one excuses the other, and the needles
// that would be excused are the short ones, four and five letters, which are exactly where a miss costs the most.
//
// The consequence is deliberate and has a price: a minified name can still ask for a signed approval. That is the side
// of the trade this product takes.
const SHORT = ["c", "s", "a", "m"].join("");
const SHORT_LEET = "c5am";
const LONG = ["c", "a", "s", "i", "n", "o"].join("");
const LONG_LEET = "c4s1n0";
// A mangled name of the shape a bundler emits: 35 characters, letters with digits mixed into them, no separator.
const IDENTIFIER = `ebpmyqczednjgzrybflfctwq${SHORT_LEET}qtozs`;
// A raw occurrence inside a long generated-looking run, which the span rule already excuses.
const RAW_IN_RUN = `a1bc${LONG}abcdef2g`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-normalised-hit-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, ".output/server", name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

async function run(root: string): Promise<{ code: number | null; warnings: string[]; errors: string[] }> {
  const codes: number[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "warn").mockImplementation(((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  }) as never);
  vi.spyOn(console, "error").mockImplementation(((...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  }) as never);
  try {
    await enforceBuiltOutputGuard(root);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return { code: codes.length > 0 ? codes[0] : null, warnings, errors };
}

async function codeFor(serverFile: string): Promise<number | null> {
  const { code } = await run(await appWith({ "index.mjs": serverFile }));
  return code;
}

describe("a hit that only a normalisation produced", () => {
  it("refuses the build for review, naming the file, the offset and the variant", async () => {
    const { code, errors } = await run(await appWith({ "index.mjs": `var ${IDENTIFIER}=1;\n` }));

    expect(code).toBe(1);
    const printed = errors.join("\n");
    expect(printed).toContain(".output/server/index.mjs");
    expect(printed).toMatch(/offset \d+/);
    expect(printed).toContain("variant");
  });

  it("refuses a four-letter term inside a generated identifier, the case that started this", async () => {
    expect(await codeFor(`var ${IDENTIFIER}=1;\n`)).toBe(1);
  });

  it("refuses a six-letter term inside a generated identifier", async () => {
    expect(await codeFor(`var ebpmyqczednjgzrybflfctwq${LONG_LEET}qtozs=defineNitroPlugin();\n`)).toBe(1);
  });

  it("refuses a disguised word at a boundary, in plain text", async () => {
    expect(await codeFor(`export const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("refuses a letter-spaced word, whose variant cannot be placed in the file at all", async () => {
    expect(await codeFor(`export const label = "play ${LONG.split("").join(" ")} tonight";\n`)).toBe(1);
  });
});

describe("a hit the raw text contains is a finding too", () => {
  it("refuses a raw occurrence inside a generated-looking run", async () => {
    // Changed deliberately: this used to pass, because a raw hit inside a run that looked generated was excused. That
    // excuse is gone for the same reason the variant one is - a minifier's name and a composed name are the same
    // artifact - so nothing the scanner can see is excused now.
    expect(await codeFor(`var ${RAW_IN_RUN}=1;\n`)).toBe(1);
  });

  it("does not let one raw hit hide a disguised word elsewhere in the same file", async () => {
    expect(await codeFor(`var ${RAW_IN_RUN}=1;\nexport const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("judges every occurrence, so three chance identifiers cannot hide one written word", async () => {
    // Three disguised identifiers plus a letter-spaced word: the identifiers and the word are all findings in the
    // variant pass, which is where a five-occurrence cap used to stop judging.
    const three = `var ${IDENTIFIER}a=1,${IDENTIFIER}b=2,${IDENTIFIER}c=3;\nexport const label = "play ${LONG.split("").join(" ")} tonight";\n`;
    expect(await codeFor(three)).toBe(1);
  });

  it("counts a matched file it cannot read back as unjudged rather than as clean", async () => {
    // The fail-closed branch: a file the report names but this pass cannot open is a hit it cannot judge. It is counted
    // as unlocated, and the report says so instead of leaving the file looking read.
    const root = await appWith({ "index.mjs": "export default 1;\n" });
    const located = printBuiltOutputHitLocations(
      root,
      { matchedFiles: [".output/server/gone.mjs"], matchedSnippets: [LONG] },
      () => {},
    );
    expect(located.unlocated).toBe(1);
    expect(located.located).toBe(0);
  });

  it("judges matched files past the number it prints", async () => {
    // Twelve matched files: eleven whose only hit is excused, and in the last one a letter-spaced word, which is a
    // finding in a different variant - the shape a capped scan would never reach.
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i += 1) {
      // Named so it sorts last: the scan walks the directory in name order, and a written word that lands inside the
      // first ten files would survive a ten-file cap and prove nothing.
      files[i === 11 ? "z12.mjs" : `chunk${i}.mjs`] = i === 11
        ? `export const label = "play ${LONG.split("").join(" ")} tonight";\n`
        : `var ${RAW_IN_RUN}${i}=1;\n`;
    }
    const { code } = await run(await appWith(files));
    expect(code).toBe(1);
  });
});
