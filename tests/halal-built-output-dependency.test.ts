import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isDependencyOnlyChunk } from "../src/compiler/index.js";
import { printBuiltOutputHitLocations } from "../src/halal-core/build-output-guard.js";
import { scanBuiltOutput, scanBuiltOutputParts, withBuiltOutputReviewPolicy } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

// Assembled so this test file itself never contains the literal flagged word.
const FLAGGED = ["on", "li", "ne", "-", "ca", "si", "no"].join("");
const CHUNK = "chunks/vendor-abc123.mjs";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

async function project(files: Record<string, string>, recorded?: Record<string, string>): Promise<{ root: string; outDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-dep-chunks-"));
  roots.push(root);
  const outDir = path.join(root, ".resux");
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  if (recorded) {
    const chunks = Object.fromEntries(Object.entries(recorded).map(([name, hash]) => [name, { sha256: hash }]));
    await mkdir(path.join(outDir, "manifest"), { recursive: true });
    await writeFile(path.join(outDir, "manifest", "dependency-chunks.json"), JSON.stringify({ version: 1, chunks }));
  }
  return { root, outDir };
}

function evaluate(root: string, outDir: string) {
  const contentTexts = scanBuiltOutput(root, outDir);
  return evaluateRules(
    { routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: [], i18nWords: [], contentTexts, endpoints: [], allowedData: { applied: [], rejected: [] } } as never,
    withBuiltOutputReviewPolicy({ projectName: "p" } as never),
  );
}

describe("built-output scan of dependency chunks", () => {
  it("decides dependency origin from the bundler's module list", () => {
    expect(isDependencyOnlyChunk(["/app/node_modules/hljs/lib/a.js", "/app/node_modules/@scope/x/b.js"])).toBe(true);
    expect(isDependencyOnlyChunk(["/app/node_modules/hljs/lib/a.js", "\0vite/preload-helper"])).toBe(true);
    expect(isDependencyOnlyChunk(["\0vite/preload-helper"])).toBe(false);
    expect(isDependencyOnlyChunk([])).toBe(false);
    expect(isDependencyOnlyChunk(["/app/node_modules/hljs/a.js", "/app/pages/index.mjs"])).toBe(false);
    expect(isDependencyOnlyChunk(["/app/src/node_modules_helper/a.js"])).toBe(false);
    expect(isDependencyOnlyChunk(["C:\\app\\node_modules\\lib\\a.js"])).toBe(true);
  });

  it("does not run keyword rules on a recorded dependency chunk whose bytes match", async () => {
    const text = `export const words=["${FLAGGED}"];`;
    const { root, outDir } = await project({ [`.output/public/__resux/${CHUNK}`]: text }, { [CHUNK]: sha(text) });
    expect(evaluate(root, outDir).status).toBe("allowed");
    const parts = scanBuiltOutputParts(root, outDir);
    expect(parts.appTexts).toHaveLength(0);
    expect(parts.dependencyTexts.map((entry) => entry.file)).toEqual([`.output/public/__resux/${CHUNK}`]);
  });

  it("still flags the same chunk without a record, and when its bytes changed after the build", async () => {
    const text = `export const words=["${FLAGGED}"];`;
    const none = await project({ [`.output/public/__resux/${CHUNK}`]: text });
    expect(evaluate(none.root, none.outDir).status).not.toBe("allowed");
    const edited = await project({ [`.output/public/__resux/${CHUNK}`]: `${text}\n` }, { [CHUNK]: sha(text) });
    expect(evaluate(edited.root, edited.outDir).status).not.toBe("allowed");
  });

  it("still flags a word in the project's own chunk next to a clean dependency chunk", async () => {
    const dependency = `export const words=["${FLAGGED}"];`;
    const own = `export const page="${FLAGGED}";`;
    const { root, outDir } = await project(
      { [`.output/public/__resux/${CHUNK}`]: dependency, ".output/public/__resux/chunks/page-1.mjs": own },
      { [CHUNK]: sha(dependency), "chunks/page-1.mjs": "0".repeat(64) },
    );
    const report = evaluate(root, outDir);
    expect(report.status).not.toBe("allowed");
    expect(report.matchedFiles).toEqual([".output/public/__resux/chunks/page-1.mjs"]);
  });

  it("ignores a malformed or path-escaping record", async () => {
    const text = `export const words=["${FLAGGED}"];`;
    const { root, outDir } = await project({ [`.output/public/__resux/${CHUNK}`]: text }, { [`../${CHUNK}`]: sha(text), [CHUNK]: "not-a-hash" });
    expect(evaluate(root, outDir).status).not.toBe("allowed");
  });

  it("prints file and offset for a hit and never the matched text", async () => {
    const text = `const a=1;\nconst b="${FLAGGED}";`;
    const { root, outDir } = await project({ ".output/server/index.mjs": text });
    const report = evaluate(root, outDir);
    const lines: string[] = [];
    printBuiltOutputHitLocations(root, report, (line) => lines.push(line));
    const printed = lines.join("\n");
    expect(printed).toContain(".output/server/index.mjs");
    expect(printed).toMatch(/offset \d+/);
    expect(printed.toLowerCase()).not.toContain(FLAGGED);
  });
});
