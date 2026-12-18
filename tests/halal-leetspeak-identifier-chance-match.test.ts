import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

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

describe("a hit the raw text contains is judged by the span rule", () => {
  it("passes a raw occurrence inside a generated-looking run, and counts it once", async () => {
    // The dedup case: this occurrence is excused as a generated name, and the normalised variant of the same text must
    // not count it a second time as a finding.
    expect(await codeFor(`var ${RAW_IN_RUN}=1;\n`)).toBeNull();
  });

  it("does not let an excused raw hit hide a disguised word elsewhere in the same file", async () => {
    // The raw hit for this needle is excused; the same needle as a leetspeak word further down is not.
    expect(await codeFor(`var ${RAW_IN_RUN}=1;\nexport const label = "play ${LONG_LEET} tonight";\n`)).toBe(1);
  });

  it("judges every occurrence, so three excused runs cannot hide one written word", async () => {
    const three = `var ${RAW_IN_RUN}=1,${RAW_IN_RUN}b=2,${RAW_IN_RUN}c=3;\nexport const label = "play ${LONG_LEET} tonight";\n`;
    expect(await codeFor(three)).toBe(1);
  });

  it("judges matched files past the number it prints", async () => {
    // Twelve matched files: eleven whose only hit is excused, and in the last one a letter-spaced word, which is a
    // finding in a different variant - the shape a capped scan would never reach.
    const files: Record<string, string> = {};
    for (let i = 0; i < 12; i += 1) {
      files[`chunk${i}.mjs`] = i === 11
        ? `export const label = "play ${LONG.split("").join(" ")} tonight";\n`
        : `var ${RAW_IN_RUN}${i}=1;\n`;
    }
    const { code } = await run(await appWith(files));
    expect(code).toBe(1);
  });
});
