import { afterEach, describe, expect, it } from "vitest";
import { mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { printBuiltOutputHitLocations } from "../src/halal-core/build-output-guard.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

// Assembled so this test file itself never contains the literal flagged word.
const FLAGGED = ["c", "s", "a", "m"].join("");

async function writeBuiltFile(contents: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-halal-normalized-hit-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  roots.push(root);
  await mkdir(path.join(root, ".output", "server"), { recursive: true });
  await writeFile(path.join(root, ".output", "server", "index.mjs"), contents, "utf8");
  return root;
}

describe("built-output hit locations", () => {
  it("names the variant that produced a hit the raw file does not contain, with its offset and a masked window", async () => {
    // The file only holds the letters spaced apart, so only the collapsed-letters variant produces the sequence.
    const root = await writeBuiltFile(`const note = "${FLAGGED.split("").join(" ")}";\n`);
    const lines: string[] = [];
    printBuiltOutputHitLocations(
      root,
      { matchedFiles: [".output/server/index.mjs"], matchedSnippets: [FLAGGED] },
      (line) => lines.push(line),
    );
    const printed = lines.join("\n");
    expect(printed).toContain('"collapsed-letters" variant');
    expect(printed).toMatch(/offset \d+/);
    expect(printed).toContain("*".repeat(FLAGGED.length));
    expect(printed.toLowerCase()).not.toContain(FLAGGED);
  });

  it("still reports a hit that sits in written text without naming a variant", async () => {
    const root = await writeBuiltFile(`const note = "${FLAGGED}";\n`);
    const lines: string[] = [];
    printBuiltOutputHitLocations(
      root,
      { matchedFiles: [".output/server/index.mjs"], matchedSnippets: [FLAGGED] },
      (line) => lines.push(line),
    );
    const printed = lines.join("\n");
    expect(printed).toContain("in written text");
    expect(printed).not.toContain("variant");
    expect(printed.toLowerCase()).not.toContain(FLAGGED);
  });
});
