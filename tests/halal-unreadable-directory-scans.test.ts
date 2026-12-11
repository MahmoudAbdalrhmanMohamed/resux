import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanPages } from "../src/halal-core/scanner/scanPages.js";
import { scanRoutes } from "../src/halal-core/scanner/scanRoutes.js";
import { scanApiRoutes } from "../src/halal-core/scanner/scanApiRoutes.js";
import { scanTranslations } from "../src/halal-core/scanner/scanTranslations.js";
import { scanEnvNames } from "../src/halal-core/scanner/scanEnvNames.js";

// Every one of these scanners used to swallow a read failure and contribute nothing, so a folder that existed and
// could not be read scanned as if it were empty and the build passed with its content unseen. A folder that is not
// there is a different thing and still contributes nothing. The shapes below fail the same way on every platform: a
// file where the folder belongs gives ENOTDIR, not a permission error Windows would not produce.

async function project(): Promise<string> {
  return await mkdtemp(path.join(os.tmpdir(), "resux-unreadable-scans-"));
}

describe("a folder a directory scan cannot read", () => {
  it("stops the pages scan naming the folder", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages"), "not a directory\n");
    expect(() => scanPages(root)).toThrow(/Cannot scan .*pages: the folder could not be listed/);
  });

  it("stops the route scan naming the folder", async () => {
    const root = await project();
    await writeFile(path.join(root, "pages"), "not a directory\n");
    expect(() => scanRoutes(root)).toThrow(/Cannot scan .*pages: the folder could not be listed/);
  });

  it("stops the api route scan naming the folder", async () => {
    const root = await project();
    await writeFile(path.join(root, "server"), "not a directory\n");
    expect(() => scanApiRoutes(root)).toThrow(/Cannot scan .*server: the folder could not be listed/);
  });

  it("stops the translations scan naming the folder", async () => {
    const root = await project();
    await writeFile(path.join(root, "i18n"), "not a directory\n");
    expect(() => scanTranslations(root)).toThrow(/Cannot scan .*i18n: the folder could not be listed/);
  });

  it("stops the env scan naming the project folder", async () => {
    const root = await project();
    const notAFolder = path.join(root, "not-a-folder");
    await writeFile(notAFolder, "not a directory\n");
    expect(() => scanEnvNames(notAFolder)).toThrow(/Cannot scan .*not-a-folder: the project folder could not be listed/);
  });

  it("stops the translations scan naming a catalog it cannot parse", async () => {
    const root = await project();
    await mkdir(path.join(root, "i18n"), { recursive: true });
    await writeFile(path.join(root, "i18n", "en.json"), "{ not json\n");
    expect(() => scanTranslations(root)).toThrow(/Cannot scan .*en\.json: the translation catalog is not valid JSON/);
  });

  it("contributes nothing, and does not throw, when the folders are simply not there", async () => {
    const root = await project();
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
    expect(scanPages(root)).toEqual([]);
    expect(scanRoutes(root)).toEqual([]);
    expect(scanApiRoutes(root)).toEqual([]);
    expect(scanTranslations(root)).toEqual([]);
    expect(scanEnvNames(root)).toEqual([]);
  });
});
