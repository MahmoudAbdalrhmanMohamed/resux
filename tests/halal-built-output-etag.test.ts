import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanBuiltOutput, withBuiltOutputReviewPolicy, withoutAssetEtags } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A CI build failed the built-output scan on a clean app. The hit was the four letters of a child-safety term in
// mixed case, inside a 27-character base64 ETag that Nitro writes for each bundled asset. The term is assembled
// here so this file never holds it as plain text.
const TERM = ["c", "s", "a", "M"].join("");
const NITRO_ETAG = `njNjMtx${TERM}8WHN1YqeezgJnHHI`;

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function build(serverFile: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-etag-"));
  roots.push(root);
  const target = path.join(root, ".output/server/index.mjs");
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, serverFile);
  return root;
}

function status(root: string) {
  return evaluateRules(
    {
      routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: {}, i18nWords: [],
      contentTexts: scanBuiltOutput(root), endpoints: [], allowedData: { applied: [], rejected: [] },
    } as never,
    withBuiltOutputReviewPolicy({}),
  ).status;
}

const assetEntry = (etag: string) => `const _assets = {
  ["resux:m0.mjs"]: {
    import: () => import('./chunks/raw/m0.mjs').then(r => r.default || r),
    meta: {"type":"text/javascript; charset=utf-8","etag":"\\"790-${etag}\\"","mtime":"2026-12-04T08:22:04.647Z"}
  },
};
`;

describe("built-output scan and asset ETags", () => {
  it("does not flag the term when it sits inside a Nitro asset ETag", async () => {
    expect(NITRO_ETAG).toHaveLength(27);
    const root = await build(assetEntry(NITRO_ETAG));
    expect(status(root)).toBe("allowed");
  });

  it("does not flag the term inside the multi-line asset table Nitro writes for public files", async () => {
    const root = await build(`const assets = {\n  "/favicon.svg": {\n    "type": "image/svg+xml",\n    "etag": "\\"e7-${NITRO_ETAG}\\"",\n    "mtime": "2026-12-04T08:22:05.331Z",\n    "size": 231\n  }\n};\n`);
    expect(status(root)).toBe("allowed");
  });

  it("still flags the same four letters as real text in the same file", async () => {
    const root = await build(`${assetEntry(NITRO_ETAG)}\nconst page = { title: "${TERM} images" };\n`);
    expect(status(root)).toBe("review_required");
  });

  // Changed deliberately with the word-boundary rule: the term sits inside a run of letters and digits, which is a name
  // whether or not the shape around it is exactly the one Nitro writes.
  it("does not flag the term inside a string that only imitates an ETag", async () => {
    const wrongLength = `{"etag":"\\"790-njNjMtx${TERM}G8WH\\"","mtime":"2026-12-04T08:22:04.647Z"}`;
    const noMtime = `{"etag":"\\"790-${NITRO_ETAG}\\""}`;
    const spaced = `{"etag":"\\"790-${NITRO_ETAG} \\"","mtime":"x"}`;
    for (const body of [wrongLength, noMtime, spaced]) {
      const root = await build(`const x = ${body};\n`);
      expect(status(root)).toBe("allowed");
    }
  });

  it("only blanks the ETag value and keeps the text around it", () => {
    const text = assetEntry(NITRO_ETAG);
    const out = withoutAssetEtags(text);
    expect(out).not.toContain(NITRO_ETAG);
    expect(out).toContain('"type":"text/javascript; charset=utf-8"');
    expect(out).toContain('"mtime":"2026-12-04T08:22:04.647Z"');
    expect(out).toContain("resux:m0.mjs");
  });

  it("blanks every ETag in a file with many assets", () => {
    const many = Array.from({ length: 40 }, () => assetEntry(NITRO_ETAG)).join("");
    expect(withoutAssetEtags(many).toLowerCase()).not.toContain(TERM.toLowerCase());
  });
});
