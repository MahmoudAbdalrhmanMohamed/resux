import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function project(files: Record<string, string | Buffer>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-scope-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}
const texts = (root: string) => scanContentFiles(root, root).map((entry) => `${entry.file}\n${entry.text}`).join("\n=====\n");
const files = (root: string) => [...new Set(scanContentFiles(root, root).map((entry) => entry.file))].sort();

describe("Halal Core scan scope", () => {
  it("scans public/ and assets/", async () => {
    const root = await project({
      "public/promo.html": "<p>Join our online casino</p>",
      "assets/site.css": "/* roulette */",
      "pages/index.vue": "<template><p>hi</p></template>",
    });
    expect(files(root)).toEqual(["assets/site.css", "pages/index.vue", "public/promo.html"]);
  });

  it.each([".css", ".scss", ".svg", ".xml", ".yml", ".yaml", ".csv", ".tsx", ".jsx", ".htm", ".webmanifest", ".toml"])(
    "scans %s files",
    async (ext) => {
      const root = await project({ [`public/extra${ext}`]: "poker night" });
      expect(files(root)).toEqual([`public/extra${ext}`]);
    },
  );

  it("still skips dependency, build and VCS folders and binary assets", async () => {
    const root = await project({
      "node_modules/pkg/index.js": "casino",
      ".git/config": "casino",
      ".output/server/index.mjs": "casino",
      "dist/app.js": "casino",
      ".nitro/x.json": "casino",
      "public/logo.png": Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]),
      "public/font.woff2": Buffer.from([1, 2, 3]),
      "package-lock.json": "casino",
      "pages/index.vue": "ok",
    });
    expect(files(root)).toEqual(["pages/index.vue"]);
  });

  it("respects .gitignore entries inside public/", async () => {
    const root = await project({ "public/secret/draft.html": "casino", "public/live.html": "ok", ".gitignore": "public/secret\n" });
    const { getGitignoredPaths } = await import("../src/halal-core/scanner/scanProject.js");
    const results = scanContentFiles(root, root, getGitignoredPaths(root));
    expect(results.map((entry) => entry.file)).toEqual(["public/live.html"]);
  });

  it("finds a word placed after 100 KB of padding", async () => {
    const root = await project({ "pages/index.vue": `${"a ".repeat(300_000)} online casino` });
    expect(texts(root)).toContain("casino");
  });

  it("finds a word that sits on a chunk boundary", async () => {
    const edge = 100_000 - 3;
    const root = await project({ "pages/big.ts": `${"x".repeat(edge)}casino${"y".repeat(250_000)}` });
    const joined = scanContentFiles(root, root).some((entry) => entry.text.includes("casino"));
    expect(joined).toBe(true);
  });

  it("scans the middle of a file larger than 20 MB", async () => {
    const pad = Buffer.alloc(11_000_000, "a");
    const root = await project({ "public/huge.txt": Buffer.concat([Buffer.from("roulette "), pad, Buffer.from(" blackjack "), pad, Buffer.from(" baccarat")]) });
    const all = scanContentFiles(root, root).map((entry) => entry.text).join("\n");
    expect(all).toContain("roulette");
    expect(all).toContain("blackjack");
    expect(all).toContain("baccarat");
  }, 30000);

  it("stops the scan with an error for a file over the size limit, so nothing is skipped", async () => {
    const root = await project({ "public/ok.txt": "fine" });
    const big = path.join(root, "public", "big.txt");
    await writeFile(big, "");
    await truncate(big, MAX_FILE_BYTES + 1);
    expect(() => scanContentFiles(root, root)).toThrow(/Cannot scan public\/big\.txt.*limit is 100 MB/);
  });

  it("blocks a project whose only violation is in public/ or past 100 KB", () => {
    const base = { projectType: undefined } as never;
    return Promise.all([
      project({ "pages/index.vue": "<template><p>hello</p></template>", "public/offer.html": "<h1>Play online casino and win real money</h1>" }),
      project({ "pages/index.vue": `${"hello ".repeat(40_000)} play online casino` }),
      project({ "pages/index.vue": "<template><p>hello</p></template>", "assets/x.css": "/* hello */" }),
    ]).then(([inPublic, afterPadding, clean]) => {
      expect(evaluateRules(scanProject(inPublic), base).status).toBe("blocked");
      expect(evaluateRules(scanProject(afterPadding), base).status).toBe("blocked");
      expect(evaluateRules(scanProject(clean), base).status).toBe("allowed");
    });
  });

  describe("embedded data", () => {
    const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
    // 400 base64-looking characters that happen to contain the letters "CsAm".
    const noise = "gE2EJwGgHYSnAIsI3gEKCf4BAgTnBqAdhOcAiwg+AQYCfBIcAub7Jihc0DpJCsAmi3CIUBGhTlCQrVUEh4k8EV7CFSELGHRYhgj4gQQR31JitXUMdIQUQdFy".repeat(3);
    const status = async (files: Record<string, string>) => evaluateRules(scanProject(await project(files)), {} as never).status;

    it("does not block a base64 image that contains a keyword by chance", async () => {
      expect(await status({ "public/preview.html": `<img src="data:image/png;base64,${noise}">` })).toBe("allowed");
      expect(await status({ "assets/font.css": `@font-face{src:url(data:font/woff2;base64,${noise})}` })).toBe("allowed");
    });

    it("reviews a long mixed-case run outside a data URI that is binary instead of calling it clean", async () => {
      // Changed deliberately: this used to expect "allowed". The run decodes to bytes that are not text, so the scan
      // never reads it, and a file whose only content is uninspected is not a clean file. It is review_required - the
      // build refuses unless a signed approval says a human looked at it - not blocked, because nothing was matched.
      expect(await status({ "public/blob.txt": `token ${noise} end` })).toBe("review_required");
    });

    it("still blocks a text data URI whose decoded content is a violation", async () => {
      const page = b64("<h1>Play online casino and win real money</h1>".repeat(5));
      expect(await status({ "public/p.html": `<iframe src="data:text/html;base64,${page}"></iframe>` })).toBe("blocked");
      const svg = b64('<svg xmlns="http://www.w3.org/2000/svg"><text>online casino jackpot</text></svg>'.repeat(4));
      expect(await status({ "public/p.html": `<img src="data:image/svg+xml;base64,${svg}">` })).toBe("blocked");
    });

    it("still blocks a short text data URI in a short document", async () => {
      const short = b64("online casino jackpot");
      expect(await status({ "public/p.html": `<a href="data:text/html;base64,${short}">x</a>` })).toBe("blocked");
      expect(await status({ "pages/index.vue": `<template><a href="data:text/html;base64,${short}">x</a></template>` })).toBe("blocked");
    });

    it("still blocks a short text data URI inside a longer document", async () => {
      const short = b64("online casino jackpot");
      const padding = " ".repeat(300);
      expect(await status({ "public/p.html": `${padding}<a href="data:text/html;base64,${short}">x</a>` })).toBe("blocked");
      const tiny = b64("betting");
      expect(await status({ "public/q.html": `${padding}<a href="data:text/html;base64,${tiny}">x</a>` })).toBe("blocked");
    });

    it("keeps short binary data URIs and short ordinary text unchanged", async () => {
      expect(await status({ "public/a.html": `<img src="data:image/png;base64,iVBORw0KGgo=">` })).toBe("allowed");
      expect(await status({ "public/b.html": "<p>hello world</p>" })).toBe("allowed");
    });

    it("still blocks readable text hidden in a long base64 run", async () => {
      const hidden = b64("Join our online casino and bet real money now ".repeat(12));
      expect(await status({ "public/x.txt": `payload ${hidden}` })).toBe("blocked");
    });

    it("does not treat a long lowercase run as a blob", async () => {
      // The term is a word of its own here: glued into the run it would be part of a name, which the rules do not read
      // as content (see wordBounded). What this case pins is the blob neutraliser, so the run is next to the word.
      expect(await status({ "pages/index.vue": `${"x".repeat(300)} casino ${"y".repeat(300)}` })).toBe("blocked");
    });

    it("keeps ordinary short base64 and normal text untouched", async () => {
      expect(await status({ "pages/index.vue": "<p>hello world</p>" })).toBe("allowed");
    });
  });
});
