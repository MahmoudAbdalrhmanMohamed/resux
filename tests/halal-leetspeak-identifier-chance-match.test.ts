import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

// A minifier names its variables after a hash, and undoing leetspeak over one of those names can spell a term nobody
// wrote: a 35-character identifier in a real build normalised to a four-letter term and refused the build for want of a
// signed approval, while the same commit built green locally because the minifier emitted different names.
//
// The rule is about the needle, not the name: a needle shorter than six characters needs a boundary to count, because
// four letters turn up inside a random name often enough to matter and six do not (the measurement and the arithmetic
// are in enforce.ts). So every case below is one of two things - a short needle with no boundary, which is chance, or
// anything with a boundary or a longer needle, which is written text and refuses.
const SHORT = ["c", "s", "a", "m"].join("");        // four letters: the shape that false-positived
const LONG = ["c", "a", "s", "i", "n", "o"].join(""); // six letters: never chance under the rule
const LONG_LEET = "c4s1n0";
// The four-letter term as it appeared in the real build: only the leetspeak undo produces it.
const SHORT_LEET = "c5am";
// A mangled name of the shape a bundler emits: 35 characters, letters with digits mixed into them, no separator.
const IDENTIFIER = `ebpmyqczednjgzrybflfctwq${SHORT_LEET}qtozs`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-chance-match-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  return root;
}

async function run(root: string): Promise<{ code: number | null; warnings: string[] }> {
  const codes: number[] = [];
  const warnings: string[] = [];
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    codes.push(code ?? 0);
    throw new Error(`exit ${code ?? 0}`);
  }) as never);
  vi.spyOn(console, "warn").mockImplementation(((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  }) as never);
  vi.spyOn(console, "error").mockImplementation((() => {}) as never);
  try {
    await enforceBuiltOutputGuard(root);
  } catch (error) {
    if (!/^exit /.test((error as Error).message)) throw error;
  }
  return { code: codes.length > 0 ? codes[0] : null, warnings };
}

async function codeFor(serverFile: string): Promise<number | null> {
  const { code } = await run(await appWith(serverFile));
  return code;
}

describe("a short needle inside a generated identifier", () => {
  it("is a chance match and does not stop the build", async () => {
    const { code, warnings } = await run(await appWith(`var ${IDENTIFIER}=defineNitroPlugin(function(e){return e});\nexport default ${IDENTIFIER};\n`));

    expect(code).toBeNull();
    expect(warnings.join("\n")).toContain("chance");
  });

  it("still stops the build for the same short needle as a delimited word", async () => {
    expect(await codeFor(`export const label = "notes about ${SHORT}";\n`)).toBe(1);
  });

  it("still stops the build for the short needle at a case boundary inside a name", async () => {
    // The term exists only after the leetspeak undo, and the name starts a new camelCase word at the match.
    expect(await codeFor(`export const my${SHORT_LEET[0]!.toUpperCase()}${SHORT_LEET.slice(1)}Value = 1;\n`)).toBe(1);
  });

  it("judges every hit in the file: a chance identifier does not excuse a word beside it", async () => {
    expect(await codeFor(`var ${IDENTIFIER}=1;\nexport const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
    expect(await codeFor(`export const label = "play ${LONG_LEET} tonight";\nvar ${IDENTIFIER}=1;\n`)).toBe(1);
  });

  it("judges every occurrence: three chance identifiers do not excuse one written word", async () => {
    const three = `var ${IDENTIFIER}=1,${IDENTIFIER}b=2,${IDENTIFIER}c=3;\nexport const label = "play ${LONG_LEET} tonight";\n`;
    expect(await codeFor(three)).toBe(1);
  });
});

describe("the limits that could hide a finding", () => {
  it("does not let a raw hit excused as a generated name excuse the same needle disguised elsewhere", async () => {
    // The raw hit is inside a generated name, so it is a chance match; the same needle as a leetspeak word elsewhere is
    // not, and the earlier version stopped scanning variants for a needle once the raw text had one.
    const nameWithRawTerm = `m68.${LONG_LEET.toUpperCase()}-KMr.mjs`;
    expect(await codeFor(`import("./chunks/raw/${nameWithRawTerm}");\nexport const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("judges matched files past the number it prints", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-chance-match-"));
    roots.push(root);
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
    await mkdir(path.join(root, ".output/server"), { recursive: true });
    // Twelve matched files: eleven chance identifiers and, in the last one, a written word.
    for (let i = 0; i < 12; i += 1) {
      const word = i === 11 ? `export const label = "play ${LONG_LEET} tonight";\n` : `var ${IDENTIFIER}${i}=1;\n`;
      await writeFile(path.join(root, ".output/server", `chunk${i}.mjs`), word);
    }
    const { code } = await run(root);
    expect(code).toBe(1);
  });
});

describe("a longer needle is never chance, whatever it sits inside", () => {
  it("stops the build for a six-letter term inside a generated identifier", async () => {
    expect(await codeFor(`var ebpmyqczednjgzrybflfctwq${LONG_LEET}qtozs=defineNitroPlugin();\n`)).toBe(1);
  });

  it("stops the build for the long shapes a person composes", async () => {
    const written = [
      `export const my${LONG_LEET}Games = 1;`,
      `export const my_${LONG_LEET}_list = [];`,
      `export const label = "my_${LONG_LEET}_list";`,
      `export const url = "https://my${LONG_LEET}site.example";`,
      `export const $${LONG_LEET}$ = 1;`,
      `export const MY_${LONG_LEET.toUpperCase()}_LIST = [];`,
      // A 37-character snake_case and a 34-character camelCase, the shapes a length-based rule would have excused.
      `export const averylongsnakecasenamewith${LONG_LEET}_and_more_here = 1;`,
      `export const aVeryLongCamelCaseNameWith${LONG_LEET}AndMore = 1;`,
    ];
    for (const line of written) {
      expect(await codeFor(`${line}\n`), line).toBe(1);
    }
  });

  it("stops the build for a disguised word at a boundary", async () => {
    expect(await codeFor(`export const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("stops the build for a diacritic form", async () => {
    expect(await codeFor(`export const my_cásínó_list = [];\n`)).toBe(1);
  });

  it("stops the build for a letter-spaced word, whose variant cannot be placed in the file", async () => {
    const spaced = LONG.split("").join(" ");
    expect(await codeFor(`export const label = "play ${spaced} tonight";\n`)).toBe(1);
  });
});
