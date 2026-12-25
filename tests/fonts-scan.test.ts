import { describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  emitScannedFonts,
  extractFontFamilyDeclarations,
  fontCacheKey,
  FontFetchError,
  ResuxFontScanError,
  scanDeclaredWeights,
  scanFontDeclarations,
  scannedFontRequest,
  type FontFamilyResolver,
  type FontFetcher,
  type ScannedFontFamily,
} from "../src/fonts/scan.js";
import { startMediaEndpointFixture } from "./support/media-endpoint-fixture.ts";

it.each(["assets/large.css", "app.vue"])("names an input too large to scan: %s", async (relative) => {
  await withAppRoot(async (root) => {
    await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
    await writeFile(path.join(root, relative), " ".repeat(512 * 1024) + '.test { font-family: Inter; font-weight: 700; }');
    const warnings: string[] = [];
    const warn = (message: string) => warnings.push(message);
    expect(await scanFontDeclarations(root, { warn })).toEqual([]);
    expect(await scanDeclaredWeights(root, warn)).toEqual([]);
    expect(warnings).toHaveLength(2);
    for (const warning of warnings) {
      expect(warning).toContain(relative);
      expect(warning).toContain("not inspected");
      expect(warning).toContain("512 KiB");
    }
  });
});

const WOFF2_BYTES = Buffer.from("d09GMgABAAAAAAAgAA0AAAAA", "base64");
const OFL_TEXT = [
  "Copyright 2020 The Inter Project Authors (https://github.com/rsms/inter)",
  "",
  "This Font Software is licensed under the SIL Open Font License, Version 1.1.",
  "",
].join("\n");

async function withAppRoot<T>(run: (root: string) => Promise<T>): Promise<T> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fonts-scan-"));
  try {
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function interFamily(file = "assets/app.css", line = 3): ScannedFontFamily {
  return { family: "Inter", declarations: [{ family: "Inter", file, line }] };
}

const resolveInter: FontFamilyResolver = async () => ({
  provider: "google",
  faces: [{
    src: [{ url: "https://fonts.gstatic.com/s/inter/v20/inter.woff2", format: "woff2" }],
    weight: [100, 900],
    style: "normal",
    unicodeRange: ["U+0000-00FF"],
    subset: "latin",
  }],
});

const fetchBytes: FontFetcher = async (url) => ({
  bytes: url.endsWith(".txt") ? Buffer.from(OFL_TEXT) : WOFF2_BYTES,
  finalUrl: url,
});

const request = scannedFontRequest(undefined, () => null);

describe("font-family scanning", () => {
  it("finds a family in a stylesheet and in a template's inline style", () => {
    expect(extractFontFamilyDeclarations('body { font-family: "Inter", ui-sans-serif, system-ui, sans-serif; }'))
      .toEqual([{ family: "Inter", line: 1 }]);

    const component = [
      '<template><p style="font-family: \'Playfair Display\', serif">x</p></template>',
      "<style>.title { font-family: Lora; }</style>",
    ].join("\n");
    expect(extractFontFamilyDeclarations(component)).toEqual([
      { family: "Playfair Display", line: 1 },
      { family: "Lora", line: 2 },
    ]);
  });

  it("leaves generic stacks, system fonts, variable references and declared faces alone", () => {
    const css = [
      ".a { font-family: system-ui, sans-serif; }",
      '.b { font-family: "Segoe UI", Tahoma, sans-serif; }',
      ".c { font-family: var(--font-inter); }",
      '@font-face { font-family: "Brand"; src: url("/brand.woff2"); }',
    ].join("\n");
    expect(extractFontFamilyDeclarations(css)).toEqual([]);
  });

  it("reports where each family is declared, skipping configured, ignored and self-hosted ones", async () => {
    await withAppRoot(async (root) => {
      await mkdir(path.join(root, "assets"), { recursive: true });
      await mkdir(path.join(root, "pages"), { recursive: true });
      await writeFile(
        path.join(root, "assets/app.css"),
        [
          ":root { font-family: Inter, sans-serif; }",
          '.hero { font-family: "Playfair Display", serif; }',
          ".brand { font-family: Brand; }",
        ].join("\n"),
      );
      await writeFile(
        path.join(root, "pages/index.vue"),
        '<template><h1 style="font-family: Lora">hi</h1></template>\n<style>@font-face { font-family: Brand; src: url("/brand.woff2"); }</style>',
      );

      const scanned = await scanFontDeclarations(root, { configured: ["inter"], ignore: ["Playfair Display"] });
      expect(scanned.map((family) => family.family)).toEqual(["Lora"]);
      expect(scanned[0].declarations).toEqual([{ family: "Lora", file: "pages/index.vue", line: 1 }]);
    });
  });

  it("accepts a custom fetcher that returns bare bytes, and names the requested URL as their source", async () => {
    // A fetcher written before the result object existed returns bytes and nothing else. The licence path used to read
    // `.bytes` straight off whatever came back, so a bare Uint8Array failed there silently rather than loudly; the
    // outcome is normalised now, and the requested URL stands in for the provenance it cannot know.
    await withAppRoot(async (root) => {
      const legacyFetcher = (async (url: string) => (
        url.endsWith(".txt") ? new Uint8Array(Buffer.from(OFL_TEXT)) : new Uint8Array(WOFF2_BYTES)
      )) as unknown as FontFetcher;

      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        fetchFont: legacyFetcher,
      });

      expect(result.files).toHaveLength(1);
      const manifest = JSON.parse(await readFile(path.join(root, "public/_resux/fonts/fonts.json"), "utf8"));
      // The requested URL stands in for the provenance a bare-bytes fetcher cannot report, and the licence still lands.
      expect(manifest.families[0].sources).toEqual(["https://fonts.gstatic.com/s/inter/v20/inter.woff2"]);
      expect(manifest.families[0].licence).toEqual(expect.objectContaining({
        source: "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt",
        textIncluded: true,
      }));
    });
  });

  it("emits the file into public, the @font-face rule and a manifest naming its source", async () => {
    await withAppRoot(async (root) => {
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        fetchFont: fetchBytes,
      });

      expect(result.files).toHaveLength(1);
      expect(result.files[0]).toMatch(/^inter-[0-9a-f]{10}\.woff2$/);
      expect(await readFile(path.join(root, "public/_resux/fonts", result.files[0]))).toEqual(WOFF2_BYTES);
      expect(result.css).toContain('font-family: "Inter"');
      expect(result.css).toContain('font-weight: 100 900');
      expect(result.css).toContain(`url("${"/_resux/fonts"}/${result.files[0]}")`);
      expect(result.css).toContain("unicode-range: U+0000-00FF");

      const manifest = JSON.parse(await readFile(path.join(root, "public/_resux/fonts/fonts.json"), "utf8"));
      expect(manifest.generatedBy).toBe("resuxjs/fonts");
      expect(manifest.families).toEqual([
        expect.objectContaining({
          family: "Inter",
          provider: "google",
          files: result.files,
          sources: ["https://fonts.gstatic.com/s/inter/v20/inter.woff2"],
          licence: {
            kind: "OFL-1.1",
            file: "inter-LICENSE.txt",
            source: "https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt",
            textIncluded: true,
          },
        }),
      ]);
    });
  });

  it("writes the licence text next to the files, named after the family", async () => {
    await withAppRoot(async (root) => {
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        fetchFont: fetchBytes,
      });

      const licence = await readFile(path.join(root, "public/_resux/fonts/inter-LICENSE.txt"), "utf8");
      expect(licence.trim()).toBe(OFL_TEXT.trim());
      expect(licence.endsWith("\n")).toBe(true);
      expect(result.manifest.families[0].licence.textIncluded).toBe(true);
    });
  });

  it("tries the next licence path when the first one is not there", async () => {
    await withAppRoot(async (root) => {
      const requested: string[] = [];
      await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        fetchFont: async (url) => {
          requested.push(url);
          if (url.includes("/ofl/inter/OFL.txt")) {
            throw new FontFetchError("raw.githubusercontent.com responded 404", 404);
          }
          return { bytes: url.endsWith(".txt") ? Buffer.from(OFL_TEXT) : WOFF2_BYTES, finalUrl: url };
        },
      });

      const licenceUrls = requested.filter((url) => url.endsWith(".txt"));
      expect(licenceUrls[0]).toContain("/ofl/inter/OFL.txt");
      expect(licenceUrls[1]).toContain("/apache/inter/LICENSE.txt");
    });
  });

  it("leaves a family out of the output when its licence text is missing", async () => {
    // The bytes arrived and the terms did not. Shipping the files anyway is a compliance gap, and stopping the build
    // over a provider's missing text is not something the person running it can fix, so the default writes nothing for
    // that family and says why. No font file reaches public/, which is the part that matters.
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        warn: (message) => warnings.push(message),
        fetchFont: async (url) => {
          if (url.endsWith(".txt")) {
            throw new FontFetchError("raw.githubusercontent.com responded 404", 404);
          }
          return { bytes: WOFF2_BYTES, finalUrl: url };
        },
      });
      expect(result.unresolved).toEqual(["Inter"]);
      expect(result.files).toEqual([]);
      await expect(readFile(path.join(root, "public/_resux/fonts/inter-LICENSE.txt"), "utf8")).rejects.toThrow();
      const said = warnings.join("\n");
      expect(said).toContain('Cannot find the licence text for the font family "Inter"');
      expect(said).toContain('The build continued without "Inter"');
      expect(said).toContain("The page requests that family from the provider at runtime instead");
    });
  });

  it("fails the build when the provider publishes licence text and none of it is there", async () => {
    await withAppRoot(async (root) => {
      const error = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        onLicenceMissing: "error",
        fetchFont: async (url) => {
          if (url.endsWith(".txt")) {
            throw new FontFetchError("raw.githubusercontent.com responded 404", 404);
          }
          return { bytes: WOFF2_BYTES, finalUrl: url };
        },
      }).then(() => null, (reason: unknown) => reason as Error);

      expect(error).toBeInstanceOf(ResuxFontScanError);
      const message = error!.message;
      expect(message).toContain('Cannot find the licence text for the font family "Inter" from google, used in assets/app.css:3');
      expect(message).toContain("https://raw.githubusercontent.com/google/fonts/main/ofl/inter/OFL.txt");
      expect(message).toContain("https://raw.githubusercontent.com/google/fonts/main/apache/inter/LICENSE.txt");
      expect(message).toContain('scan.onLicenceMissing: "warn" in the resuxjs/fonts module options in resux.config.ts');
      expect(message).toContain('add "Inter" to fonts.scan.ignore in resux.config.ts');
      await expect(readFile(path.join(root, "public/_resux/fonts/inter-LICENSE.txt"), "utf8")).rejects.toThrow();
    });
  });

  it("writes the naming licence file and keeps building when onLicenceMissing is warn", async () => {
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        onLicenceMissing: "warn",
        fetchFont: async (url) => {
          if (url.endsWith(".txt")) {
            throw new FontFetchError("raw.githubusercontent.com responded 404", 404);
          }
          return { bytes: WOFF2_BYTES, finalUrl: url };
        },
        warn: (message) => warnings.push(message),
      });

      const licence = await readFile(path.join(root, "public/_resux/fonts/inter-LICENSE.txt"), "utf8");
      expect(licence).toContain("Inter (google)");
      expect(licence).toContain("https://fonts.google.com/attribution");
      expect(result.manifest.families[0].licence.textIncluded).toBe(false);
      expect(warnings[0]).toContain('No licence text found for "Inter" from google');
    });
  });

  it("keeps building when onError is warn, leaving a family without its licence out of the output", async () => {
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        onError: "warn",
        fetchFont: async (url) => {
          if (url.endsWith(".txt")) {
            throw new FontFetchError("raw.githubusercontent.com responded 404", 404);
          }
          return { bytes: WOFF2_BYTES, finalUrl: url };
        },
        warn: (message) => warnings.push(message),
      });

      expect(result.unresolved).toEqual(["Inter"]);
      expect(warnings[0]).toContain('Cannot find the licence text for the font family "Inter"');
    });
  });

  it("records the terms in a licence file when the provider publishes no text", async () => {
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: async () => ({
          provider: "fontshare",
          faces: [{ src: [{ url: "https://cdn.fontshare.com/x/inter.woff2", format: "woff2" }], weight: 400 }],
        }),
        fingerprint: "fontshare",
        version: "1",
        request,
        fetchFont: fetchBytes,
        warn: (message) => warnings.push(message),
      });

      const licence = await readFile(path.join(root, "public/_resux/fonts/inter-LICENSE.txt"), "utf8");
      expect(licence).toContain("Inter (fontshare)");
      expect(licence).toContain("https://www.fontshare.com/licenses");
      expect(result.manifest.families[0].licence.textIncluded).toBe(false);
      expect(warnings[0]).toContain('No licence text found for "Inter" from fontshare');
    });
  });

  it("serves a rebuild from the cache instead of the network", async () => {
    await withAppRoot(async (root) => {
      const options = {
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        cacheDir: path.join(root, "cache"),
      };
      await emitScannedFonts({ ...options, fetchFont: fetchBytes });

      const resolveAgain = vi.fn(resolveInter);
      const fetchAgain = vi.fn(fetchBytes);
      const second = await emitScannedFonts({ ...options, resolve: resolveAgain, fetchFont: fetchAgain });

      expect(second.files).toHaveLength(1);
      expect(resolveAgain).not.toHaveBeenCalled();
      expect(fetchAgain).not.toHaveBeenCalled();
    });
  });

  it("leaves a family no provider has to the browser, naming it, where it is declared and how to silence it", async () => {
    // A family no configured provider has cannot be self-hosted by anyone, so stopping the build was the wrong answer:
    // the browser falls back to a system font for that name. It is recorded as left to the browser and warned about.
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const logged: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily("assets/theme.css", 7)],
        resolve: async () => null,
        fingerprint: "google",
        version: "1",
        request,
        warn: (message) => warnings.push(message),
        log: (message) => logged.push(message),
        fetchFont: fetchBytes,
      });

      expect(result.leftToBrowser).toEqual(["Inter"]);
      expect(result.unresolved).toEqual([]);
      expect(result.css).toBe("");
      expect(result.files).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('Left the font family "Inter" to the browser');
      expect(warnings[0]).toContain("assets/theme.css:7");
      expect(warnings[0]).toContain('No configured font provider has a family named "Inter"');
      expect(warnings[0]).toContain('provider: "local"');
      expect(warnings[0]).toContain("fonts.scan.ignore in resux.config.ts");
      // The typo case is the risk this trade accepts, so the warning says it out loud.
      expect(warnings[0]).toContain("misspelled family name falls back the same way");
      expect(logged.join("\n")).toContain('left a family to the browser: "Inter"');
    });
  });

  it("keeps building when a family a provider has cannot be downloaded", async () => {
    // A family the scan read out of CSS is a discovery, so a provider outage is not a defect in the project and does
    // not stop it: the family is left to a runtime stylesheet link, and the warning names it and says so. A build that
    // stopped here is what took CI down on a provider's 503.
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily("assets/theme.css", 7)],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        warn: (message) => warnings.push(message),
        fetchFont: async () => new Response("not found", { status: 404 }),
      });
      expect(result.unresolved).toEqual(["Inter"]);
      expect(result.files).toEqual([]);
      expect(warnings.join("\n")).toContain('Cannot self-host the font family "Inter"');
      expect(warnings.join("\n")).toContain("assets/theme.css:7");
      // The sentence has to match what happens now: the build carried on, and the page asks the provider at runtime.
      expect(warnings.join("\n")).toContain("The build continues and the page requests that family from the provider at runtime");
    });
  });

  it("stops the build for a family the scan found when the project asks it to", async () => {
    await withAppRoot(async (root) => {
      await expect(emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        onError: "error",
        fetchFont: async () => {
          throw new Error("fonts.gstatic.com responded 503");
        },
      })).rejects.toThrow(/fonts\.gstatic\.com responded 503/);
    });
  });

  it("keeps building in warn mode and keeps the runtime link for a family it could not download", async () => {
    await withAppRoot(async (root) => {
      const warnings: string[] = [];
      const result = await emitScannedFonts({
        rootDir: root,
        families: [interFamily()],
        resolve: resolveInter,
        fingerprint: "google",
        version: "1",
        request,
        onError: "warn",
        warn: (message) => warnings.push(message),
        fetchFont: async () => new Response("not found", { status: 404 }),
      });

      // `unresolved` is what keeps its runtime stylesheet link, so it is still the list for a family the provider has.
      expect(result.unresolved).toEqual(["Inter"]);
      expect(result.leftToBrowser).toEqual([]);
      expect(result.css).toBe("");
      expect(result.files).toEqual([]);
      expect(warnings[0]).toContain('Cannot self-host the font family "Inter"');
    });
  });

  it("keys the cache on the family and the request it was downloaded for", () => {
    const base = { fingerprint: "google", family: "Inter", request };
    expect(fontCacheKey(base)).toBe(fontCacheKey({ ...base, family: "inter" }));
    expect(fontCacheKey(base)).not.toBe(fontCacheKey({ ...base, request: { ...request, subsets: ["arabic"] } }));
    expect(fontCacheKey(base)).not.toBe(fontCacheKey({ ...base, fingerprint: "google,bunny" }));
  });

  it("requests a variable weight range and the latin subset by default", () => {
    expect(scannedFontRequest(undefined, () => null)).toEqual({
      weights: ["100 900"],
      styles: ["normal"],
      subsets: ["latin"],
    });
    expect(scannedFontRequest(
      { weights: ["regular", 700], styles: ["italic"], subsets: ["arabic"] },
      (value) => (value === 700 ? "700" : value === "regular" ? "400" : null),
    )).toEqual({ weights: ["400", "700"], styles: ["italic"], subsets: ["arabic"] });
  });
});

describe("fonts module scanning in a real build", () => {
  it("self-hosts a family declared only in app CSS and serves it from the app's origin", async () => {
    const cacheDirectory = await mkdtemp(path.join(os.tmpdir(), "resux-fonts-scan-cache-"));
    try {
      const fixture = await startMediaEndpointFixture(
        "fonts-scan-build",
        {
          "resux.config.ts": `export default { modules: [["resuxjs/fonts", { scan: { cacheDir: ${JSON.stringify(cacheDirectory.split(path.sep).join("/"))} } }]] };`,
          "assets/app.css": ':root { font-family: "Inter", system-ui, sans-serif; }',
        },
        {
          page: '<template><main class="page">hello</main></template>',
          beforeBuild: async (root) => {
            // Seed the cache the way a previous build would have, so this test needs no network.
            await emitScannedFonts({
              rootDir: root,
              families: [interFamily()],
              resolve: resolveInter,
              fingerprint: "google",
              version: "1",
              request,
              cacheDir: cacheDirectory,
              fetchFont: fetchBytes,
            });
          },
        },
      );
      try {
        const html = await (await fetch(fixture.base)).text();
        expect(html).toContain('@font-face');
        expect(html).toContain('font-family: "Inter"');
        expect(html).toMatch(/url\("\/_resux\/fonts\/inter-[0-9a-f]{10}\.woff2"\)/);
        expect(html).not.toContain("fonts.googleapis.com");

        const manifest = await (await fetch(`${fixture.base}/_resux/fonts/fonts.json`)).json();
        expect(manifest.families).toEqual([expect.objectContaining({ family: "Inter", provider: "google" })]);
        const served = await fetch(`${fixture.base}/_resux/fonts/${manifest.families[0].files[0]}`);
        expect(served.status).toBe(200);
        expect(Buffer.from(await served.arrayBuffer())).toEqual(WOFF2_BYTES);

        const licence = await fetch(`${fixture.base}/_resux/fonts/${manifest.families[0].licence.file}`);
        expect(licence.status).toBe(200);
        expect(await licence.text()).toContain("SIL Open Font License");
      } finally {
        await fixture.close();
      }
    } finally {
      await rm(cacheDirectory, { recursive: true, force: true });
    }
  });
});
