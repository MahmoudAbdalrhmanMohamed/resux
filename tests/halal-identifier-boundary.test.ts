import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { checkChildSafety } from "../src/halal-core/rules/childSafetyRules.js";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";

// A build of a real app was BLOCKED on four letters inside a minified identifier in a third-party bundle. A BLOCK cannot
// be waived by any flag, config or approval, so the only route the tool left was renaming the minifier's names - getting
// past the guard, and again for every bundle the project ever ships. A name is not text anybody can read, so a rule
// stops at a longer run of letters and digits; prose, a string, a slug, a route and an env var name still block.
//
// The terms are assembled so this file never holds one as plain text: the scanner reads the framework's own tree.
const TERM = ["c", "s", "a", "m"].join("");
const IN_A_NAME = ["c", "S", "a", "m"].join("");
// The shape a bundler emits: letters and digits, no separator, the term four letters inside it.
const MANGLED = `_kEx${IN_A_NAME}9fQ2vRnogFBl52lb6kYnbQ9PQY`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

type ScanData = Parameters<typeof evaluateRules>[0];

function status(scanned: Partial<ScanData>, policy: Record<string, unknown> = {}): string {
  return evaluateRules(
    {
      routes: [],
      pages: [],
      components: [],
      metadata: {},
      envNames: [],
      dependencies: {},
      i18nWords: [],
      contentTexts: [],
      endpoints: [],
      ...scanned,
    } as never,
    { projectType: "website", ...policy },
  ).status;
}

const contentStatus = (text: string, file = "pages/index.vue") => status({ contentTexts: [{ file, text }] });

describe("a term inside a name is not content", () => {
  it("does not match the term inside the identifier that blocked the build", () => {
    expect(checkChildSafety(`const ${MANGLED} = 1;`)).toEqual([]);
    expect(contentStatus(`const ${MANGLED} = 1;`, "public/ocean/57823.js")).toBe("allowed");
  });

  it.each([
    ["a mangled name with digits around the term", `var ${MANGLED}=1;`],
    ["a camelCase name that starts with the term", "const cSamplerRate = 44100;"],
    ["a camelCase name that ends with the term", "export const readCSampler = () => 1;"],
    ["a property on an object", "const audio = { sampleRate: 44100, cSampler: true };"],
    ["a name with digits on both sides", "var a1csam2b = 1;"],
    ["a long lowercase run", "var ebpmyqczednjgzrybflfctwqcsamqtozs = 1;"],
  ])("does not fire on %s", (_label, text) => {
    expect(contentStatus(text, "public/ocean/57823.js")).toBe("allowed");
  });
});

describe("what the rule is for still blocks", () => {
  it.each([
    ["prose", `<p>a page about ${TERM}</p>`],
    ["a string literal", `export const t = "${TERM} images";`],
    ["capitals", `<p>${TERM.toUpperCase()}</p>`],
    ["a plural", `<p>${TERM}s in the report</p>`],
    ["a term glued to the content word it names", `<p>see ${TERM}porn.example</p>`],
    ["a slug", `<a href="/${TERM}-shop">x</a>`],
    ["an underscored name", `<p>${TERM}_shop</p>`],
    ["parentheses", `<p>(${TERM})</p>`],
  ])("still blocks %s", (_label, text) => {
    expect(contentStatus(text)).toBe("blocked");
  });

  it("names the whole glued form it matched", () => {
    expect(checkChildSafety(`see ${TERM}porn.example`)).toEqual([`${TERM}porn`]);
  });
});

describe("the sweep: every keyword rule stops at a name", () => {
  // A term the rule carries as a plain word, the prose that must still block, and the category action that decides the
  // verdict. Every one of these matched inside a name before the fix, because the patterns were bare substrings.
  const cases: Array<[string, string]> = [
    ["casino", "an online casino"],
    ["sportsbook", "our sportsbook"],
    ["jackpot", "the jackpot"],
    ["roulette", "roulette table"],
    ["blackjack", "blackjack rules"],
    ["lottery", "lottery draw"],
    ["wagering", "wagering requirements"],
    ["pornography", "free pornography"],
    ["prostitution", "prostitution services"],
    ["onlyfans", "an onlyfans page"],
    ["keylogger", "a keylogger"],
    ["ransomware", "a ransomware note"],
    ["spyware", "a spyware module"],
    ["botnet", "a botnet"],
    ["malware", "a malware sample"],
    ["phishing", "a phishing page"],
    ["usury", "usury rates"],
    ["narcotics", "narcotics delivery"],
    ["explosives", "explosives sales"],
    ["terrorism", "terrorism"],
    ["assassination", "an assassination market"],
  ];

  it.each(cases)("does not fire on %s inside a name", (term) => {
    expect(contentStatus(`var _kEx${term}9fQ2v = 1;`, "public/vendor/bundle.js")).toBe("allowed");
  });

  it.each(cases)("still fires on %s as a word", (_term, prose) => {
    expect(contentStatus(`<p>${prose}</p>`)).not.toBe("allowed");
  });

  it.each(["casinos", "keyloggers", "botnets", "stealers", "jackpots"])(
    "still fires on the plural %s, which is the same word",
    (plural) => {
      expect(contentStatus(`<p>${plural}</p>`)).not.toBe("allowed");
    },
  );

  it("still reads a route, an env var name and metadata", () => {
    expect(status({ routes: ["/casino"] })).toBe("blocked");
    expect(status({ envNames: ["CASINO_API_KEY"] })).toBe("blocked");
    expect(status({ metadata: { title: "online casino" } })).toBe("blocked");
  });
});

describe("the whole path: a project that ships a third-party minified bundle", () => {
  async function project(bundle: string, page: string): Promise<string> {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-identifier-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "public", "ocean"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "ocean-probe", version: "0.0.0", type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), page);
    await writeFile(path.join(root, "public", "ocean", "57823.js"), bundle);
    return root;
  }

  const bundle = `(function(){var ${MANGLED}=function(n){return n*2},${MANGLED}Rate=44100;window.ocean={s:${MANGLED},r:${MANGLED}Rate}})();\n`;

  it("scans the bundle clean and builds", async () => {
    const root = await project(bundle, "<template><main><p>home</p></main></template>\n");
    const scanned = scanContentFiles(root, root);
    const report = evaluateRules(
      {
        routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
        contentTexts: scanned, endpoints: [],
      } as never,
      { projectType: "website" },
    );
    expect(report.matchedSnippets).toEqual([]);
    expect(report.status).toBe("allowed");
  });

  it("still blocks the same term written in the page", async () => {
    const root = await project(bundle, `<template><main><p>${TERM} images</p></main></template>\n`);
    const scanned = scanContentFiles(root, root);
    expect(
      evaluateRules(
        {
          routes: [], pages: [], components: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
          contentTexts: scanned, endpoints: [],
        } as never,
        { projectType: "website" },
      ).status,
    ).toBe("blocked");
  });

  it("builds the app, which is where the finding surfaced", async () => {
    const root = await project(bundle, "<template><main><p>home</p></main></template>\n");
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
    await writeFile(path.join(root, "resux.halal.config.ts"), 'export default { projectType: "website" };\n');
    // The fixture brings its own Nitro config: the generated one imports resuxjs/nitro-config, which does not resolve
    // from a throwaway directory, and this test is about the scan, not about module resolution.
    await writeFile(path.join(root, "nitro.config.ts"), "export default {};\n");
    const cliEntry = path.resolve(__dirname, "../dist/bin.js");
    const run = spawnSync(process.execPath, [cliEntry, "build"], {
      cwd: root,
      encoding: "utf8",
      timeout: 220_000,
      env: { ...process.env, NO_COLOR: "1" },
    });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
    expect(run.status, output).toBe(0);
  }, 240_000);
});
