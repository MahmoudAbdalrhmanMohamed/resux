import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enforceBuiltOutputGuard } from "../src/halal-core/enforce.js";

// A minifier names its variables after a hash, and undoing leetspeak over one of those names can spell a keyword that
// nobody wrote: a 36-character identifier in a real build normalised to "csam" and refused the build for want of a
// signed approval, while the same commit built green locally because the minifier emitted different names. A hit that
// exists only inside such an identifier is a chance match, counted and reported, not a review finding. Written text
// keeps its teeth: a word with a boundary beside it is a word.
const WORD = ["c", "a", "s", "i", "n", "o"].join("");
const LEET = "c4s1n0";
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

describe("a leetspeak hit inside a generated identifier", () => {
  it("is a chance match and does not stop the build", async () => {
    const root = await appWith(`var ${IDENTIFIER}=defineNitroPlugin(function(e){return e});\nexport default ${IDENTIFIER};\n`);

    const { code, warnings } = await run(root);

    expect(code).toBeNull();
    expect(warnings.join("\n")).toContain("generated identifier");
  });

  it("still stops the build for the same letters in written text", async () => {
    const root = await appWith(`export const label = "notes about ${WORD}";\n`);

    const { code } = await run(root);

    expect(code).toBe(1);
  });

  it("still stops the build for a disguised word with a boundary beside it", async () => {
    const root = await appWith(`export const label = "play ${LEET} tonight";\n`);

    const { code } = await run(root);

    expect(code).toBe(1);
  });
});
