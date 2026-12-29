import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard, printBuiltOutputHitLocations } from "../src/halal-core/build-output-guard.js";

// A term inside a longer run of letters or digits is a name, and a name is not content: the word-boundary rule stops the
// patterns there, in the file's own letters and in every normalised form of them. This file used to pin the opposite -
// that such a hit was review_required, because a minifier's name and a name composed to slip a term past the scanner are
// the same artifact. They are, and the owner's decision is that neither is a finding: a BLOCK cannot be waived, so a
// chance name in a bundle left a project with nothing to do but rename a minifier's identifiers.
//
// What still stops a build is a disguised word where the text reads as text: a leetspeak word in a string, or a
// letter-spaced one. Both are pinned below.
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
    const { code, errors } = await run(await appWith({ "index.mjs": `export const label = "play ${SHORT_LEET} tonight";\n` }));

    expect(code).toBe(1);
    const printed = errors.join("\n");
    expect(printed).toContain(".output/server/index.mjs");
    expect(printed).toMatch(/offset \d+/);
    expect(printed).toContain("variant");
  });

  it("continues when a four-letter term sits inside a generated identifier", async () => {
    expect(await codeFor(`var ${IDENTIFIER}=1;\n`)).toBeNull();
  });

  it("continues when a six-letter term sits inside a generated identifier", async () => {
    expect(await codeFor(`var ebpmyqczednjgzrybflfctwq${LONG_LEET}qtozs=defineNitroPlugin();\n`)).toBeNull();
  });

  it("refuses a disguised word at a boundary, in plain text", async () => {
    expect(await codeFor(`export const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("refuses a letter-spaced word, whose variant cannot be placed in the file at all", async () => {
    expect(await codeFor(`export const label = "play ${LONG.split("").join(" ")} tonight";\n`)).toBe(1);
  });
});

describe("a hit the raw text contains is a finding too", () => {
  it("continues for a raw occurrence inside a generated-looking run", async () => {
    // Changed deliberately: this used to be excused, then it was refused, and now the rule stops at the run itself - the
    // letters sit inside a longer run of letters and digits, which is a name.
    expect(await codeFor(`var ${RAW_IN_RUN}=1;\n`)).toBeNull();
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
