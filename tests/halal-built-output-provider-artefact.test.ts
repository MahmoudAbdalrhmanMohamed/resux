import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveArtefactRoot, scanBuiltOutput, scanBuiltOutputParts, withBuiltOutputReviewPolicy } from "../src/halal-core/scanner/scanBuiltOutput.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// The built-output pass is the last line of the gate: it is what reads the artefact a visitor is actually served. It
// required `.output` at the app root, so on a vercel build (`.vercel/output`) and a netlify build (`dist`) it scanned
// nothing and returned an empty result that read as clean. These cases pin the pass to the artefact the deploy target
// wrote, and pin what it must still find inside it.

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

// Assembled so this file never carries the literal flagged word.
const FLAGGED = ["on", "li", "ne", "-", "ca", "si", "no"].join("");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const UNFOLDABLE = "const s=[hc(gc(e,`href`),t),n===null?`-`:n,gc(e,`integrity`)||``].join(` `);\n";
const VENDOR = `export const words=["${FLAGGED}"];`;
const PROJECT = `export const page="${FLAGGED}";`;

interface Fixture {
  root: string;
  outDir: string;
}

async function artefact(clientRoot: string, options: { withVendorRecord?: boolean } = {}): Promise<Fixture> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-provider-artefact-"));
  roots.push(root);
  const outDir = path.join(root, ".resux");
  const files: Record<string, string> = {
    // The framework's own client runtime and one of its chunks: generated code the project did not write.
    [`${clientRoot}/chunks/runtime-client-DFf6zzdI.mjs`]: UNFOLDABLE,
    [`${clientRoot}/runtime/index.aB3dK9mQ.mjs`]: UNFOLDABLE,
    // A chunk the bundler made only from installed packages, recorded in the manifest the client build writes.
    [`${clientRoot}/chunks/vendor-abc123.mjs`]: VENDOR,
    // A file the project owns, in the same shipped folder, with a word that must be caught.
    [`${clientRoot}/chunks/page-1.mjs`]: PROJECT,
  };
  for (const [relative, contents] of Object.entries(files)) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, contents, "utf8");
  }
  if (options.withVendorRecord !== false) {
    await mkdir(path.join(outDir, "manifest"), { recursive: true });
    await writeFile(
      path.join(outDir, "manifest", "dependency-chunks.json"),
      JSON.stringify({ version: 1, chunks: { "chunks/vendor-abc123.mjs": { sha256: sha(VENDOR) } } }),
      "utf8",
    );
  }
  return { root, outDir };
}

function evaluate(root: string, outDir: string, target?: string) {
  const contentTexts = scanBuiltOutput(root, outDir, target);
  return evaluateRules(
    { routes: [], pages: [], components: [], apiRoutes: [], metadata: {}, envNames: [], dependencies: [], i18nWords: [], contentTexts, endpoints: [], allowedData: { applied: [], rejected: [] } } as never,
    withBuiltOutputReviewPolicy({ projectName: "p" } as never),
  );
}

describe("the built-output pass on a provider's artefact", () => {
  it("reads a vercel artefact and catches a word in the project's own shipped file", async () => {
    const { root, outDir } = await artefact(".vercel/output/static/__resux");
    const report = evaluate(root, outDir);
    expect(report.status).not.toBe("allowed");
    expect(report.matchedFiles).toEqual([".vercel/output/static/__resux/chunks/page-1.mjs"]);
    const parts = scanBuiltOutputParts(root, outDir);
    expect(parts.artefact.root).toBe(path.join(root, ".vercel", "output"));
    // The dependency chunk stays apart from app text, and the framework's runtime is not reported against the project.
    expect(parts.dependencyTexts.map((entry) => entry.file)).toEqual([".vercel/output/static/__resux/chunks/vendor-abc123.mjs"]);
  });

  it("reads a netlify artefact the same way", async () => {
    const { root, outDir } = await artefact("dist/__resux");
    const report = evaluate(root, outDir);
    expect(report.status).not.toBe("allowed");
    expect(report.matchedFiles).toEqual(["dist/__resux/chunks/page-1.mjs"]);
    expect(scanBuiltOutputParts(root, outDir).artefact.root).toBe(path.join(root, "dist"));
  });

  it("treats the same files identically under .output", async () => {
    const { root, outDir } = await artefact(".output/public/__resux");
    const report = evaluate(root, outDir);
    expect(report.status).not.toBe("allowed");
    expect(report.matchedFiles).toEqual([".output/public/__resux/chunks/page-1.mjs"]);
    expect(scanBuiltOutputParts(root, outDir).artefact.root).toBe(path.join(root, ".output"));
  });

  it("catches the word in a provider build even when the dependency record is missing", async () => {
    const { root, outDir } = await artefact(".vercel/output/static/__resux", { withVendorRecord: false });
    const report = evaluate(root, outDir);
    expect(report.status).not.toBe("allowed");
    expect(report.matchedFiles).toContain(".vercel/output/static/__resux/chunks/vendor-abc123.mjs");
    expect(report.matchedFiles).toContain(".vercel/output/static/__resux/chunks/page-1.mjs");
  });

  it("reads the artefact its deploy target wrote when another target's is still in the tree", async () => {
    // A project that built for node once and now builds for vercel keeps `.output` beside `.vercel/output`. Choosing by
    // existence read the old artefact, so the file that ships was never scanned and the build reported clean on it.
    const { root, outDir } = await artefact(".vercel/output/static/__resux");
    await mkdir(path.join(root, ".output", "server"), { recursive: true });
    await writeFile(path.join(root, ".output", "server", "index.mjs"), "export const fromTheEarlierBuild = 1;\n", "utf8");
    const parts = scanBuiltOutputParts(root, outDir, undefined, "vercel");
    expect(parts.artefact.root).toBe(path.join(root, ".vercel", "output"));
    expect(parts.artefact.fallback).toBe(false);
    expect(parts.appTexts.map((entry) => entry.file)).toContain(".vercel/output/static/__resux/chunks/page-1.mjs");
    expect(evaluate(root, outDir, "vercel").matchedFiles).toEqual([".vercel/output/static/__resux/chunks/page-1.mjs"]);
  });

  it("resolves the root from the deploy target, and records a fallback when the target's own directory is absent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-artefact-target-"));
    roots.push(root);
    await mkdir(path.join(root, ".output"), { recursive: true });
    await mkdir(path.join(root, ".vercel", "output"), { recursive: true });
    // Both directories exist: the target decides, not the probe order.
    expect(resolveArtefactRoot(root, "vercel")).toEqual({ root: path.join(root, ".vercel", "output"), reason: "", fallback: false });
    expect(resolveArtefactRoot(root, "node").root).toBe(path.join(root, ".output"));
    // The netlify directory is absent, so the pass settles on another one - and says so, naming the target it expected
    // and the directory it read instead, in the record that reaches the console and the signed report.
    const fallback = resolveArtefactRoot(root, "netlify");
    expect(fallback.root).toBe(path.join(root, ".output"));
    expect(fallback.fallback).toBe(true);
    expect(fallback.reason).toContain("netlify");
    expect(fallback.reason).toContain("dist");
    expect(fallback.reason).toContain(".output");
    const parts = scanBuiltOutputParts(root, path.join(root, ".resux"), undefined, "netlify");
    expect(parts.scanSkips.map((skip) => skip.reason).join(" ")).toContain("built-output pass read a fallback root");
    // Cloudflare writes .output too, so it is in the map rather than reaching it through a probe.
    expect(resolveArtefactRoot(root, "cloudflare")).toEqual({ root: path.join(root, ".output"), reason: "", fallback: false });
    // A target the map does not know is recorded like the others, so a value added to ResuxDeployTarget later cannot
    // inherit a silent probe: the pass reads what it can and the record says which target it could not place.
    const unknown = resolveArtefactRoot(root, "some-future-target");
    expect(unknown.root).toBe(path.join(root, ".output"));
    expect(unknown.fallback).toBe(true);
    expect(unknown.reason).toContain("some-future-target");
    expect(unknown.reason).toContain(".output");
    // With no target to decide with, the probe is all there is and the record does not call it a fallback.
    expect(resolveArtefactRoot(root)).toEqual({ root: path.join(root, ".output"), reason: "", fallback: false });
  });

  it("says the pass did not run when the build left no artefact, instead of reporting clean", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-no-artefact-"));
    roots.push(root);
    const outDir = path.join(root, ".resux");
    await mkdir(outDir, { recursive: true });
    const parts = scanBuiltOutputParts(root, outDir);
    expect(parts.artefact.root).toBeNull();
    expect(parts.scanSkips.map((skip) => skip.reason).join(" ")).toContain("built-output pass did not run");
    expect(parts.appTexts).toEqual([]);
    expect(parts.dependencyTexts).toEqual([]);
  });
});
