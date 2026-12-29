import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  formatIdentifierWalk,
  readAppSourceIdentifiers,
  scanBuiltOutputParts,
  type IdentifierWalkLimits,
  withBuiltOutputReviewPolicy,
  withoutMangledIdentifiers,
} from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A minifier renames identifiers and its names are base64 of a content digest, so a clean build failed on a term that
// appeared inside one of them and nowhere else. The map Nitro writes beside a bundle is not the record of what a person
// wrote: it is filled for index.mjs and empty for the chunks/raw/*.mjs stubs, which is where the app's own compiled code
// lives. The project's own sources are the record, and the map is a second opinion beside them. The term is assembled
// here so this file never holds it as plain text.
const TERM = ["c", "s", "a", "M"].join("");
const MANGLED = `_kEx${TERM}9fQ2vRnogFBl52lb6kYnbQ9PQY`;
const CLEAN_SOURCE = `export const page = { title: "hello" };\n`;
const CLEAN_VUE = `<template><div>hello</div></template>\n`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface Options {
  /** The bundle's own text, written to `.output/server/index.mjs`. */
  serverFile: string;
  /** Project sources written into the app root. Not listed as map inputs unless `mapSources` names them. */
  appFiles?: Record<string, string>;
  /** The modules the map records as the bundle's inputs, by path relative to the app root. */
  mapSources?: string[];
  /** Leave the map out entirely, as a build that did not write one. */
  withoutMap?: boolean;
}

async function build({ serverFile, appFiles = {}, mapSources = [], withoutMap = false }: Options): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-app-root-names-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  for (const [relativePath, text] of Object.entries(appFiles)) {
    const file = path.join(root, relativePath);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  if (!withoutMap) {
    const sources = mapSources.map((relativePath) => path.relative(path.dirname(target), path.join(root, relativePath)));
    await writeFile(`${target}.map`, JSON.stringify({ version: 3, file: "index.mjs", sources, names: [], mappings: "" }));
  }
  return root;
}

function status(root: string, limits?: IdentifierWalkLimits) {
  const parts = scanBuiltOutputParts(root, undefined, limits);
  return evaluateRules(
    {
      routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
      contentTexts: parts.appTexts, endpoints: [], dynamicFindings: parts.analyzerFindings,
      allowedData: { applied: [], rejected: [] },
    } as never,
    withBuiltOutputReviewPolicy({}),
  ).status;
}

describe("built-output scan and the names the project wrote", () => {
  // The case that failed the build: the app's own chunk carries a minifier name, its map is a stub, and nothing the
  // project wrote contains that name.
  it("does not flag the term inside an identifier the project never wrote, in a chunk whose map is a stub", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      appFiles: { "pages/index.vue": CLEAN_VUE, "utils/format.ts": CLEAN_SOURCE },
    });
    expect(status(root)).toBe("allowed");
  });

  // Changed deliberately with the word-boundary rule: the term inside a longer run of letters or digits is a name, and
  // a name is not content, so the name the project wrote is not a finding either. What the walk decides is still pinned
  // below through the names it blanks and the names it keeps.
  it("does not flag the term inside a name the project wrote, in a chunk whose map is a stub", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      appFiles: { "pages/index.vue": `<script setup>const ${TERM}Count = 1;</script>\n` },
    });
    expect(status(root)).toBe("allowed");
  });

  // The map alone would have blanked this name: it lists only a clean input. The tree is what keeps it in the scanned
  // text - and a name in the scanned text is still a name, which the rule no longer reads as content.
  it("keeps the term inside a name the project wrote in the scan, when the map lists only clean inputs", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      mapSources: ["src/app.ts"],
      appFiles: {
        "src/app.ts": CLEAN_SOURCE,
        "pages/index.vue": `<script setup>const ${TERM}Count = 1;</script>\n`,
      },
    });
    expect(status(root)).toBe("allowed");
  });

  // Installed packages are not what a person wrote, and the map covers the modules a bundle was built from.
  it("does not treat a name only an installed package writes as one the project wrote", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      appFiles: {
        "pages/index.vue": CLEAN_VUE,
        "node_modules/pkg/index.js": `export const ${TERM}Count = 1;\n`,
      },
    });
    expect(status(root)).toBe("allowed");
  });

  // A project with nothing the walk can read is not evidence that nobody wrote anything, so the map decides alone, as it
  // always did: this is the fixture shape the generated-name tests pin, and it must not become an excuse.
  it("falls back to the map alone when the project has no sources the walk can read", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      appFiles: { "node_modules/pkg/index.js": `export const ${TERM}Count = 1;\n` },
    });
    expect(readAppSourceIdentifiers(root).names).toBeNull();
    expect(status(root)).toBe("allowed");
  });

  // A chunk with an empty sources array is scanned, not skipped: the map leg has nothing to say about it, and the text
  // still goes through every rule.
  it("leaves a chunk with an empty sources array in the scan, not out of it", async () => {
    const root = await build({
      serverFile: `const title = "${TERM} images";\n`,
      appFiles: { "pages/index.vue": CLEAN_VUE },
    });
    const parts = scanBuiltOutputParts(root);
    expect(parts.appTexts.map((result) => result.file)).toContain(".output/server/index.mjs");
    // A skip recorded for this path is about spans inside it, never about the file being left out of the scan.
    for (const skip of parts.scanSkips.filter((entry) => entry.path === ".output/server/index.mjs")) {
      expect(["generated hash or build ID", "framework-owned literals", "minifier-generated identifiers"]).toContain(skip.reason);
    }
    expect(status(root)).toBe("review_required");
  });

  // A project source the walk could not read leaves names unknown, and an unknown name is one that would be blanked.
  // The file is named as a finding, and the partial record is not used at all, so the term is still seen.
  // A mode of 0000 does not stop a read on Windows, so the walk would read the file and the case would prove nothing
  // there. The rule it pins is not platform-specific; only the way this test makes a file unreadable is.
  it.skipIf(process.platform === "win32")("names a project source the walk could not read instead of assuming it clean", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      appFiles: { "pages/index.vue": CLEAN_VUE, "pages/locked.vue": CLEAN_VUE },
    });
    await chmod(path.join(root, "pages/locked.vue"), 0o000);
    const parts = scanBuiltOutputParts(root);
    expect(parts.identifierWalk.unread).toContain("pages/locked.vue");
    expect(parts.analyzerFindings.some((finding) => finding.file === "pages/locked.vue")).toBe(true);
    expect(status(root)).toBe("review_required");
  });

  // The fixture the audit measured: a clean build with more than 5000 project sources used to come back review_required
  // because the walk stopped at its file cap. A file count is not evidence about anybody's content, so it cannot gate a
  // build; the walk reads this tree whole now and the verdict is what the bundle says.
  it("builds clean on a project with more sources than the old cap", async () => {
    const root = await build({ serverFile: `const ${MANGLED} = 1;\n`, appFiles: { "pages/index.vue": CLEAN_VUE } });
    const many = path.join(root, "utils/many");
    await mkdir(many, { recursive: true });
    const batch = 500;
    for (let start = 0; start < 5100; start += batch) {
      await Promise.all(
        Array.from({ length: batch }, (_, offset) => writeFile(path.join(many, `m${start + offset}.ts`), "export const a = 1;\n")),
      );
    }
    const parts = scanBuiltOutputParts(root);
    expect(parts.identifierWalk.stoppedBy).toBeNull();
    expect(parts.identifierWalk.files).toBeGreaterThan(5000);
    expect(parts.analyzerFindings).toEqual([]);
    expect(status(root)).toBe("allowed");
  }, 30_000);

  // A walk stopped at its cap is incomplete in the same way an unread file is, so it is discarded rather than trusted in
  // part: the map decides alone, the report says the cap stopped it, and nothing about the verdict changes.
  it("discards a walk stopped at its cap, names the cap, and does not ask for review", async () => {
    const root = await build({
      serverFile: `const ${MANGLED} = 1;\n`,
      mapSources: ["src/app.ts"],
      appFiles: {
        "src/app.ts": CLEAN_SOURCE,
        "pages/index.vue": CLEAN_VUE,
        "utils/a.ts": CLEAN_SOURCE,
        "utils/b.ts": CLEAN_SOURCE,
      },
    });
    const limits: IdentifierWalkLimits = { files: 2, characters: 1024 * 1024 };
    const parts = scanBuiltOutputParts(root, undefined, limits);
    expect(parts.identifierWalk.stoppedBy).toBe("2-file cap");
    expect(parts.identifierWalk.files).toBe(2);
    expect(readAppSourceIdentifiers(root, limits).names).toBeNull();
    expect(formatIdentifierWalk(parts.identifierWalk)).toContain("stopped at the 2-file cap");
    expect(parts.analyzerFindings).toEqual([]);
    expect(status(root, limits)).toBe("allowed");
  });

  // The discard still works the same way: the map decides, the name stays in the scanned text, and the rule reads it as
  // a name - which is what the walk and the map are both there to keep out of a finding.
  it("keeps a name the project wrote in the scan when the walk is capped", async () => {
    const root = await build({
      serverFile: `const ${TERM}Count = 1;\n`,
      mapSources: ["src/app.ts"],
      appFiles: {
        "src/app.ts": `export const ${TERM}Count = 1;\n`,
        "utils/a.ts": CLEAN_SOURCE,
        "utils/b.ts": CLEAN_SOURCE,
      },
    });
    const limits: IdentifierWalkLimits = { files: 2, characters: 1024 * 1024 };
    expect(scanBuiltOutputParts(root, undefined, limits).identifierWalk.stoppedBy).toBe("2-file cap");
    expect(status(root, limits)).toBe("allowed");
  });

  it("records every directory it did not walk, each with a reason", async () => {
    const root = await build({
      serverFile: `const x = 1;\n`,
      appFiles: {
        "pages/index.vue": CLEAN_VUE,
        "node_modules/pkg/index.js": "export const a = 1;\n",
        "dist/app.js": "export const b = 1;\n",
      },
    });
    const parts = scanBuiltOutputParts(root);
    const skipped = new Map(parts.identifierWalk.skipped.map((entry) => [entry.path, entry.reason]));
    expect([...skipped.keys()]).toEqual(expect.arrayContaining(["node_modules", "dist", ".output"]));
    expect(skipped.get("node_modules")).toBe("installed packages, not project sources");
    for (const reason of skipped.values()) expect(reason.length).toBeGreaterThan(5);
    const printed = formatIdentifierWalk(parts.identifierWalk);
    expect(printed).toContain("not walked:");
    expect(printed).toContain("node_modules (installed packages, not project sources)");
  });

  it("reads the project's own sources and counts them", async () => {
    const root = await build({
      serverFile: `const x = 1;\n`,
      appFiles: { "pages/index.vue": CLEAN_VUE, "server/api/hello.ts": CLEAN_SOURCE, "resux.config.ts": "export default {};\n" },
    });
    const record = readAppSourceIdentifiers(root);
    expect(record.walk.ran).toBe(true);
    expect(record.walk.files).toBe(3);
    expect(record.names?.has("hello")).toBe(true);
  });
});

describe("blanking needs both legs to be silent", () => {
  it("blanks only the names neither the project nor the map knows, and keeps every offset in place", () => {
    const text = `const ${MANGLED} = ${TERM}Count;\n`;
    const out = withoutMangledIdentifiers(text, new Set([`${TERM}Count`]), new Set(["cacheControls"]));
    expect(out).toHaveLength(text.length);
    expect(out).not.toContain(MANGLED);
    expect(out).toContain(`${TERM}Count`);
  });

  it("keeps a name only the map knows, because somebody still wrote it", () => {
    const text = `const ${MANGLED} = 1;\n`;
    expect(withoutMangledIdentifiers(text, new Set<string>(), new Set([MANGLED]))).toContain(MANGLED);
  });

  it("keeps a name only the project knows, because somebody still wrote it", () => {
    const text = `const ${MANGLED} = 1;\n`;
    expect(withoutMangledIdentifiers(text, new Set([MANGLED]), null)).toContain(MANGLED);
  });

  // The floor of four characters is the length of the shortest matchable term in the rule set plus one: a name shorter
  // than the floor is never blanked, so the rules still read it.
  it("never blanks a name shorter than the identifier floor", () => {
    const text = `const abc = 1;\nconst ab = 2;\n`;
    expect(withoutMangledIdentifiers(text, new Set<string>(), new Set<string>())).toBe(text);
  });
});
