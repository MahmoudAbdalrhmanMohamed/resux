import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanTranslationCatalogs, scanTranslations } from "../src/halal-core/scanner/scanTranslations.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { createReviewSample } from "../src/halal-core/review/createReviewSample.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { i18nMessageSourcesFromConfig } from "../src/halal-core/config.js";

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

describe("the catalogs the project's config names", () => {
  it("samples the catalog the config names and never a decoy in locales/", async () => {
    const root = await project();
    await write(root, "resux.config.ts", "export default defineResuxConfig({});\n");
    await write(root, "translations/en.json", JSON.stringify({ nav: { home: "Real copy" } }));
    await write(root, "locales/en.json", JSON.stringify({ nav: { home: "Decoy copy" } }));

    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./translations/en.json" } });
    expect(scan.words).toEqual(["Real copy"]);
    expect(scan.words).not.toContain("Decoy copy");
    expect(scan.catalogsRead).toEqual(["translations/en.json"]);
    expect(scan.source).toBe("config");
  });

  it("reads a config-named catalog outside i18n/ and locales/", async () => {
    const root = await project();
    await write(root, "src/lang/en.json", JSON.stringify({ a: "Pricing" }));

    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./src/lang/en.json" } });
    expect(scan.words).toEqual(["Pricing"]);
    expect(scan.catalogsRead).toEqual(["src/lang/en.json"]);
  });

  it("reads the catalog a loader function imports", async () => {
    const root = await project();
    await write(root, "locales/en.json", JSON.stringify({ a: "From the loader" }));
    const loader = new Function('return () => import("./locales/en.json")')() as () => unknown;

    const scan = scanTranslationCatalogs(root, { messageSources: { en: loader } });
    expect(scan.words).toEqual(["From the loader"]);
    expect(scan.catalogsRead).toEqual(["locales/en.json"]);
  });

  it("reads a catalog whose path carries a query string, the way the i18n module does", async () => {
    // src/i18n/index.ts strips "?..." and "#..." before it decides whether the path is JSON and before it reads the
    // file, so ./locales/en.json?v=1 is a catalog the app really loads. Reading the raw specifier called it a format
    // this scan does not read - a false reason - and dropped its strings from the sample.
    const root = await project();
    await write(root, "locales/en.json", JSON.stringify({ a: "Versioned copy" }));

    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./locales/en.json?v=1" } });
    expect(scan.words).toEqual(["Versioned copy"]);
    expect(scan.catalogsRead).toEqual(["locales/en.json"]);
    expect(scan.catalogsNotRead).toEqual([]);
  });

  it("reads a catalog whose path carries a hash", async () => {
    const root = await project();
    await write(root, "locales/en.json", JSON.stringify({ a: "Hashed copy" }));

    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./locales/en.json#v2" } });
    expect(scan.words).toEqual(["Hashed copy"]);
    expect(scan.catalogsRead).toEqual(["locales/en.json"]);
  });

  it("reads inline messages and says they came from the config", async () => {
    const root = await project();
    const scan = scanTranslationCatalogs(root, { messageSources: { en: { nav: { home: "Inline copy" } } } });
    expect(scan.words).toEqual(["Inline copy"]);
    expect(scan.catalogsRead).toEqual(["inline messages in resux.config (en)"]);
  });

  it("records a config-named module catalog as not read", async () => {
    const root = await project();
    await write(root, "locales/en.ts", "export default { home: 'Home' };\n");

    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./locales/en.ts" } });
    expect(scan.words).toEqual([]);
    expect(scan.catalogsNotRead).toEqual([
      { path: "locales/en.ts", reason: expect.stringContaining("module catalog") },
    ]);
  });

  it("records a config-named catalog that is not there", async () => {
    const root = await project();
    const scan = scanTranslationCatalogs(root, { messageSources: { en: "./translations/en.json" } });
    expect(scan.catalogsNotRead).toEqual([
      { path: "translations/en.json", reason: expect.stringContaining("is not there") },
    ]);
  });

  it("records a path outside the project root rather than reading it", async () => {
    const root = await project();
    const scan = scanTranslationCatalogs(root, { messageSources: { en: "../outside/en.json" } });
    expect(scan.catalogsNotRead).toEqual([
      { path: "../outside/en.json", reason: expect.stringContaining("outside the project root") },
    ]);
  });

  it("records a loader whose path cannot be read without running it", async () => {
    const root = await project();
    const loader = new Function("return function load(locale) { return fetch(locale) }")() as () => unknown;
    const scan = scanTranslationCatalogs(root, { messageSources: { en: loader } });
    expect(scan.catalogsNotRead).toEqual([
      { path: "i18n.messages.en", reason: expect.stringContaining("cannot be read without running it") },
    ]);
  });

  it("falls back to the folders when the config names nothing, and says it is a fallback", async () => {
    const root = await project();
    await write(root, "locales/en.json", JSON.stringify({ a: "Folder copy" }));

    const scan = scanTranslationCatalogs(root, { messageSources: {} });
    expect(scan.source).toBe("fallback");
    expect(scan.catalogsRead).toEqual(["locales/en.json"]);
  });
});

describe("what the sample and the report say about where the list came from", () => {
  it("carries the config source and the config note", async () => {
    const root = await project();
    await write(root, "translations/en.json", JSON.stringify({ a: "Real copy" }));

    const sample = createReviewSample(scanProject(root, { i18nMessages: { en: "./translations/en.json" } }));
    expect(sample.translations.catalogs.source).toBe("config");
    expect(sample.translations.catalogs.read).toEqual(["translations/en.json"]);
    expect(sample.translations.catalogs.foldersRead).toEqual([]);
    expect(sample.translations.catalogs.note).toContain("i18n.messages names");
  });

  it("says a fallback sample may not match the catalogs the app loads", async () => {
    const root = await project();
    await write(root, "locales/en.json", CATALOG);

    const sample = createReviewSample(scanProject(root));
    expect(sample.translations.catalogs.source).toBe("fallback");
    expect(sample.translations.catalogs.foldersRead).toEqual(["i18n/", "locales/"]);
    expect(sample.translations.catalogs.note).toContain("may not match the catalogs the app actually loads");
  });

  it("writes the fallback and its consequence into the signed report", async () => {
    const root = await project();
    const outDir = path.join(root, ".resux");
    await write(root, "locales/en.json", CATALOG);

    generateHalalReport(scanProject(root), { projectType: "website" }, outDir);
    const markdown = await readFile(path.join(outDir, "halal-report.md"), "utf8");
    expect(markdown).toContain("fell back to walking");
    expect(markdown).toContain("may not match the catalogs the app actually loads");
  });

  it("names the config as the source when the config named the catalogs", async () => {
    const root = await project();
    const outDir = path.join(root, ".resux");
    await write(root, "translations/en.json", JSON.stringify({ a: "Real copy" }));

    generateHalalReport(scanProject(root, { i18nMessages: { en: "./translations/en.json" } }), { projectType: "website" }, outDir);
    const markdown = await readFile(path.join(outDir, "halal-report.md"), "utf8");
    expect(markdown).toContain("i18n.messages` names");
  });
});

// The compiler and the i18n module accept the message map in more than one place, and the scan has to read the same one
// the app loads. `resolveModuleEntry` in the compiler builds a module's options as `{ ...fromConfig, ...tupleOptions }`,
// and `buildRuntimeI18nConfig` merges `{ ...configFromResux.messages, ...inline.messages }`, so a tuple's messages win
// over the top-level block per locale. A scan that read only the top-level block would sample a decoy there and call it
// the config's own list, which is the defect this scan exists to remove.

describe("every shape a messages map can arrive in", () => {
  it("reads the top-level i18n.messages block", () => {
    const sources = i18nMessageSourcesFromConfig({ i18n: { messages: { en: "./locales/en.json" } } });
    expect(sources).toEqual({ en: "./locales/en.json" });
  });

  it("reads the module tuple when the module is named resuxjs/i18n", () => {
    const sources = i18nMessageSourcesFromConfig({
      modules: [["resuxjs/i18n", { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ en: "./translations/en.json" });
  });

  it("reads the module tuple when the module is named i18n", () => {
    const sources = i18nMessageSourcesFromConfig({
      modules: [["i18n", { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ en: "./translations/en.json" });
  });

  it("reads the module tuple when the module is named @resuxjs/i18n", () => {
    const sources = i18nMessageSourcesFromConfig({
      modules: [["@resuxjs/i18n", { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ en: "./translations/en.json" });
  });

  it("reads the module tuple when it passes the imported module object", () => {
    const i18nModule = { meta: { configKey: "i18n" } };
    const sources = i18nMessageSourcesFromConfig({
      modules: [[i18nModule, { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ en: "./translations/en.json" });
  });

  it("reads a tuple that names messages when the top level names none", () => {
    const sources = i18nMessageSourcesFromConfig({
      modules: [["resuxjs/i18n", { messages: { en: "./locales/en.json" } }]],
    });
    expect(sources).toBeDefined();
    expect(sources).toEqual({ en: "./locales/en.json" });
  });

  it("lets the tuple's messages win over a decoy in the top-level block", () => {
    const sources = i18nMessageSourcesFromConfig({
      i18n: { messages: { en: "./decoy.json" } },
      modules: [["resuxjs/i18n", { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ en: "./translations/en.json" });
  });

  it("keeps a locale the tuple does not name and the top level does", () => {
    const sources = i18nMessageSourcesFromConfig({
      i18n: { messages: { ar: "./translations/ar.json" } },
      modules: [["resuxjs/i18n", { messages: { en: "./translations/en.json" } }]],
    });
    expect(sources).toEqual({ ar: "./translations/ar.json", en: "./translations/en.json" });
  });

  it("ignores a tuple for a module that is not i18n", () => {
    const sources = i18nMessageSourcesFromConfig({
      modules: [["resuxjs/seo", { messages: { en: "./decoy.json" } }]],
    });
    expect(sources).toBeUndefined();
  });

  it("returns nothing when no shape names messages, so the scan falls back and says so", () => {
    expect(i18nMessageSourcesFromConfig({ modules: ["resuxjs/i18n"] })).toBeUndefined();
    expect(i18nMessageSourcesFromConfig({})).toBeUndefined();
    expect(i18nMessageSourcesFromConfig(undefined)).toBeUndefined();
  });

  it("samples the catalog the tuple names and never the decoy the top level names", async () => {
    const root = await project();
    await write(root, "decoy.json", JSON.stringify({ a: "Decoy copy" }));
    await write(root, "translations/en.json", JSON.stringify({ a: "Real copy" }));
    const sources = i18nMessageSourcesFromConfig({
      i18n: { messages: { en: "./decoy.json" } },
      modules: [["resuxjs/i18n", { messages: { en: "./translations/en.json" } }]],
    });

    const scan = scanTranslationCatalogs(root, { messageSources: sources });
    expect(scan.source).toBe("config");
    expect(scan.catalogsRead).toEqual(["translations/en.json"]);
    expect(scan.words).toEqual(["Real copy"]);
    expect(scan.words).not.toContain("Decoy copy");
  });
});
