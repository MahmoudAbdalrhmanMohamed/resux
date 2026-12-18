import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

// A minifier names its variables after a hash, and undoing leetspeak over one of those names can spell a keyword nobody
// wrote: a 36-character identifier in a real build normalised to "csam" and refused the build for want of a signed
// approval, while the same commit built green locally because the minifier emitted different names. A hit that exists
// only inside such a name is a chance match, counted and reported, not a review finding.
//
// The safety of that rests on the classifier being narrow, so every way a person writes a disguised word is a case
// here: a word at a boundary, a camelCase or snake_case compound, a `$`-prefixed name, a short name with leetspeak
// inside it, a diacritic form, and a chance identifier sitting beside real text in the same file. The last group is the
// one that used to slip through: the guard judged a file by the first hit it found.
const WORD = ["c", "a", "s", "i", "n", "o"].join("");
const LEET = "c4s1n0";
const SPACED = WORD.split("").join(" ");
// A mangled name of the shape a bundler emits: 36 characters, letters with digits mixed into them, no separator.
const IDENTIFIER = `ebpmyqczednjgzrybflfctwq${LEET}qtozs`;

const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function appWith(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-leetspeak-identifier-"));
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

describe("a leetspeak hit inside a generated identifier", () => {
  it("is a chance match and does not stop the build", async () => {
    const { code, warnings } = await run(await appWith(`var ${IDENTIFIER}=defineNitroPlugin(function(e){return e});\nexport default ${IDENTIFIER};\n`));

    expect(code).toBeNull();
    expect(warnings.join("\n")).toContain("generated identifier");
  });

  it("still stops the build for the same letters in written text", async () => {
    expect(await codeFor(`export const label = "notes about ${WORD}";\n`)).toBe(1);
  });

  it("still stops the build for a disguised word with a boundary beside it", async () => {
    expect(await codeFor(`export const label = "play ${LEET} tonight";\n`)).toBe(1);
  });

  it("judges every hit in the file, not the first one: chance identifier above real text", async () => {
    expect(await codeFor(`var ${IDENTIFIER}=1;\nexport const label = "play ${LEET} tonight";\n`)).toBe(1);
  });

  it("judges every hit in the file, not the first one: chance identifier below real text", async () => {
    expect(await codeFor(`export const label = "play ${LEET} tonight";\nvar ${IDENTIFIER}=1;\n`)).toBe(1);
  });

  it("judges every hit in the file: chance identifier above a letter-spaced word", async () => {
    expect(await codeFor(`var ${IDENTIFIER}=1;\nexport const label = "play ${SPACED} tonight";\n`)).toBe(1);
  });

  it("still refuses a hit from a transform that does not keep the text length", async () => {
    // Letter spacing removes characters, so an offset in that variant is not an offset in the file. The hit cannot be
    // placed inside a name, so it stays a finding - which is the condition the identifier check rests on.
    expect(await codeFor(`var abcdefghijklmnopqrstuvwxyzabcdefghijklmn      ${SPACED} bets;\n`)).toBe(1);
  });

  it("still refuses names a person wrote, however long or compound", async () => {
    const written = [
      `export const myC4s1n0Games = 1;`,
      `export const my_c4s1n0_list = [];`,
      `export const label = "my_c4s1n0_list";`,
      `export const url = "https://myc4s1n0site.example";`,
      `export const $c4s1n0$ = 1;`,
      `export const MY_C4S1N0_LIST = [];`,
    ];
    for (const line of written) {
      expect(await codeFor(`${line}\n`), line).toBe(1);
    }
  });

  it("still refuses a diacritic form, which a length-preserving transform maps back to text", async () => {
    const written = [
      `export const my_cásínó_list = [];`,
      `export const label = "my_cásínó_list";`,
    ];
    for (const line of written) {
      expect(await codeFor(`${line}\n`), line).toBe(1);
    }
  });
});
