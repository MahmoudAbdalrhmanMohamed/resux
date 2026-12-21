import { describe, expect, it, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanContentFiles } from "../src/halal-core/scanner/scanContent.js";
import { scanBuiltOutputParts } from "../src/halal-core/scanner/scanBuiltOutput.js";

// A scan root that does not exist used to return no files, and a scan with no files passes every rule: a caller that
// pointed the scanner at the wrong directory got a clean verdict for a project it never read. The scanner says so now.
// A project with no build output is the one case that really has nothing to scan, and it is checked by its own caller.
const roots: string[] = [];

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-scan-root-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("a scan root the scanner cannot find", () => {
  it("fails the scan naming the directory that does not exist", async () => {
    const root = await project();
    const missing = path.join(root, "does-not-exist");

    expect(() => scanContentFiles(missing, root)).toThrow(/Cannot scan .*does-not-exist: the scan directory does not exist/);
  }, 30_000);

  it("fails the scan naming a project root that does not exist", async () => {
    const root = await project();
    const missing = path.join(root, "no-such-project");

    expect(() => scanContentFiles(root, missing)).toThrow(/Cannot scan .*no-such-project: the project root does not exist/);
  }, 30_000);

  it("still scans a project that exists", async () => {
    const root = await project();

    const results = scanContentFiles(root, root);
    expect(results.some((entry) => entry.file === "pages/page.vue")).toBe(true);
  }, 30_000);
});

describe("a project with no build output", () => {
  it("has nothing to scan in its output, and says the pass did not run", async () => {
    const root = await project();

    // This used to assert an empty result with no skips: "nothing to scan, and that is not a failure". That was the
    // silent pass - on a vercel or netlify build there is no `.output` at all, so the same empty result was returned
    // for an artefact the pass never read, and a build reported clean on a scan that never happened. The pass now
    // names the artefact it looked for and records that it did not run; the identifier walk is unchanged.
    const parts = scanBuiltOutputParts(root);
    expect(parts.appTexts).toEqual([]);
    expect(parts.dependencyTexts).toEqual([]);
    expect(parts.analyzerFindings).toEqual([]);
    expect(parts.artefact.root).toBeNull();
    expect(parts.scanSkips.map((skip) => skip.reason).join(" ")).toContain("built-output pass did not run");
    // Nothing was built, so the identifier walk did not run and the map leg decides on its own, as it always did.
    expect(parts.identifierWalk).toEqual({ files: 0, skipped: [], unread: [], stoppedBy: null, ran: false });
  }, 30_000);
});
