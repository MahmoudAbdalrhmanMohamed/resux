import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanTranslationCatalogs, scanTranslations } from "../src/halal-core/scanner/scanTranslations.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { createReviewSample } from "../src/halal-core/review/createReviewSample.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// The i18n module takes a catalog path (`messages: { en: './locales/en.json' }`), and `create-resuxjs` writes the
// catalogs into `locales/`. The translation scan read `i18n/*.json` only: top level, JSON, nothing else. A project
// laid out the way the framework documents got a translation sample with no translations in it and no line saying
// why, which reads as a project with no translations at all.

async function project(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "resux-halal-catalogs-"));
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const fullPath = path.join(root, ...relativePath.split("/"));
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content);
}

const CATALOG = JSON.stringify({ nav: { home: "Home", pricing: "Pricing" } });

describe("translation catalogs the i18n module can load", () => {
  it("reads the documented locales/ layout", async () => {
    const root = await project();
    await write(root, "locales/en.json", CATALOG);

    const scan = scanTranslationCatalogs(root);
    expect(scan.words).toContain("Pricing");
    expect(scan.catalogsRead).toEqual(["locales/en.json"]);
  });

  it("reads a nested catalog such as i18n/en/index.json", async () => {
    const root = await project();
    await write(root, "i18n/en/index.json", CATALOG);

    const scan = scanTranslationCatalogs(root);
    expect(scan.words).toContain("Pricing");
    expect(scan.catalogsRead).toEqual(["i18n/en/index.json"]);
  });

  it("reads a nested catalog under locales/ as well", async () => {
    const root = await project();
    await write(root, "locales/ar/common.json", JSON.stringify({ hello: "مرحبا" }));

    expect(scanTranslationCatalogs(root).catalogsRead).toEqual(["locales/ar/common.json"]);
  });

  it("keeps reading the top-level i18n/*.json layout it read before", async () => {
    const root = await project();
    await write(root, "i18n/en.json", CATALOG);

    expect(scanTranslations(root)).toEqual(["Home", "Pricing"]);
  });

  it("reads both folders when a project has both", async () => {
    const root = await project();
    await write(root, "i18n/en.json", JSON.stringify({ a: "one" }));
    await write(root, "locales/en.json", JSON.stringify({ b: "two" }));

    const scan = scanTranslationCatalogs(root);
    expect(scan.catalogsRead).toEqual(["i18n/en.json", "locales/en.json"]);
    expect(scan.words).toEqual(["one", "two"]);
  });
});

describe("a catalog in a catalog folder that is not read", () => {
  it("names a .po catalog instead of passing over it", async () => {
    const root = await project();
    await write(root, "locales/en.po", 'msgid "Home"\nmsgstr "Accueil"\n');

    const scan = scanTranslationCatalogs(root);
    expect(scan.words).toEqual([]);
    expect(scan.catalogsNotRead).toEqual([
      { path: "locales/en.po", reason: expect.stringContaining("not a format the i18n module parses") },
    ]);
  });

  it("names a .yaml catalog instead of passing over it", async () => {
    const root = await project();
    await write(root, "locales/en.yaml", "nav:\n  home: Home\n");

    expect(scanTranslationCatalogs(root).catalogsNotRead.map((entry) => entry.path)).toEqual(["locales/en.yaml"]);
  });

  it("names a JS/TS module catalog, whose source is checked as text but whose strings are not listed", async () => {
    const root = await project();
    await write(root, "locales/en.ts", "export default { home: 'Home' };\n");

    expect(scanTranslationCatalogs(root).catalogsNotRead).toEqual([
      { path: "locales/en.ts", reason: expect.stringContaining("module catalog") },
    ]);
  });

  it("does not name an unrelated file in a catalog folder", async () => {
    const root = await project();
    await write(root, "locales/README.md", "Translations live here.\n");
    await write(root, "locales/.gitkeep", "");

    expect(scanTranslationCatalogs(root).catalogsNotRead).toEqual([]);
  });

  it("stops the scan naming a locales/ catalog that is not valid JSON", async () => {
    const root = await project();
    await write(root, "locales/en.json", "{ not json\n");

    expect(() => scanTranslationCatalogs(root)).toThrow(/Cannot scan .*en\.json: the translation catalog is not valid JSON/);
  });

  it("stops the scan naming a catalog folder it cannot list", async () => {
    const root = await project();
    await writeFile(path.join(root, "locales"), "not a directory\n");

    expect(() => scanTranslationCatalogs(root)).toThrow(/Cannot scan .*locales: the folder could not be listed/);
  });
});

describe("the review sample and the signed report", () => {
  it("lists the strings from the documented layout, so an empty translation list is not read as 'no translations'", async () => {
    const root = await project();
    await write(root, "locales/en.json", CATALOG);
    await write(root, "locales/en.po", 'msgid "Home"\n');

    const sample = createReviewSample(scanProject(root));

    expect(sample.translations.total).toBe(2);
    expect(sample.translations.shown).toEqual(["Home", "Pricing"]);
    expect(sample.translations.catalogs.read).toEqual(["locales/en.json"]);
    expect(sample.translations.catalogs.notRead.map((entry) => entry.path)).toEqual(["locales/en.po"]);
    expect(sample.translations.catalogs.foldersRead).toEqual(["i18n/", "locales/"]);
    expect(sample.evidenceCoverage.translationCatalogsNotRead).toBe(1);
  });

  it("writes the catalogs it read and the ones it did not into the signed report", async () => {
    const root = await project();
    const outDir = path.join(root, ".resux");
    await write(root, "locales/en.json", CATALOG);
    await write(root, "locales/en.yaml", "nav:\n  home: Home\n");

    const report = generateHalalReport(scanProject(root), { projectType: "website" }, outDir);

    expect(report.translationCatalogs?.read).toEqual(["locales/en.json"]);
    expect(report.translationCatalogs?.notRead.map((entry) => entry.path)).toEqual(["locales/en.yaml"]);

    const markdown = await readFile(path.join(outDir, "halal-report.md"), "utf8");
    expect(markdown).toContain("## Translation Catalogs");
    expect(markdown).toContain("- read: locales/en.json");
    expect(markdown).toContain("locales/en.yaml");
  });
});

describe("the gate over the layouts the framework documents", () => {
  it("blocks haram text in a locales/ JSON catalog", async () => {
    const root = await project();
    await write(root, "locales/en.json", JSON.stringify({ hero: { title: "Play casino games" } }));

    const result = evaluateRules(scanProject(root) as never, { projectType: "website" } as never);
    expect(result.status).toBe("blocked");
  });

  it("blocks haram text in a .po catalog, which the content scan reads as text", async () => {
    const root = await project();
    await write(root, "locales/en.po", 'msgid "hero"\nmsgstr "Play casino games"\n');

    const result = evaluateRules(scanProject(root) as never, { projectType: "website" } as never);
    expect(result.status).toBe("blocked");
  });
});
