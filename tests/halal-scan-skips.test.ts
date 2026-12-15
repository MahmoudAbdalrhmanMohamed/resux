import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { verifyReportSignature } from "../src/halal-core/report/verifyReport.js";
import type { HalalCheckResult } from "../src/halal-core/status.js";

// A folder the scan skips by rule leaves no trace today: the report is identical whether the folder held a casino or
// held nothing, because a skip and a clean read produce the same absence. The skip is legitimate - a gitignored folder
// is not part of what ships - so the fix is not a verdict, it is a record: every skipped path, with why.
//
// The folder in this fixture is both gitignored and unreadable, which is the case a stranger met: nothing throws,
// nothing is scanned, and nothing says so.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    // Restore the mode first, or the removal cannot empty the folder.
    await chmod(path.join(root, "private-cache"), 0o755).catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  }
});

async function write(root: string, file: string, contents: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), contents, "utf8");
}

async function project(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-skips-"));
  roots.push(root);
  await write(root, "package.json", JSON.stringify({ name: "skip-fixture", private: true, type: "module" }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "pages/index.vue", "<template><main>Home</main></template>\n");
  await write(root, ".gitignore", "private-cache\nnotes\n");
  // Gitignored and unreadable: the scan never opens it, so nothing throws and nothing is reported.
  await write(root, "private-cache/ledger.md", "casino roulette blackjack\n");
  await chmod(path.join(root, "private-cache"), 0o000);
  // Gitignored and readable, which is the ordinary case.
  await write(root, "notes/todo.md", "buy milk\n");
  // The two folders every project has and no report ever named.
  await write(root, "node_modules/dep/index.js", "module.exports = 1;\n");
  await write(root, ".resux/client/runtime.mjs", "export {};\n");
  // A build directory the project declared, which is generated output rather than a .gitignore entry.
  await write(root, ".build-out/bundle.mjs", "export {};\n");
  return root;
}

describe("paths the content scan skips", () => {
  it("are recorded with a reason, in the scan and in the signed report", async () => {
    const root = await project();
    const scanned = scanProject(root, { buildDir: ".build-out" });

    expect(scanned.scanSkips).toEqual([
      { path: ".build-out", reason: "generated output" },
      { path: ".resux", reason: "generated output" },
      { path: "node_modules", reason: "node_modules" },
      { path: "notes", reason: "gitignored" },
      { path: "private-cache", reason: "gitignored" },
    ]);

    // The verdict is what it was: a gitignored folder is outside what ships, so the scan stays clean.
    const outDir = path.join(root, ".output");
    const report = generateHalalReport(scanned, { projectType: "website" } as never, outDir);
    expect(report.status).toBe("allowed");
    expect(scanned.contentTexts.some((item) => item.file.startsWith("private-cache"))).toBe(false);

    const written = JSON.parse(await readFile(path.join(outDir, "halal-report.json"), "utf8")) as HalalCheckResult;
    expect(written.scanSkips).toEqual(scanned.scanSkips);
    // The record is inside the signed payload: a skip edited out of the report invalidates it.
    expect(verifyReportSignature(written)).toBe(true);
    expect(verifyReportSignature({ ...written, scanSkips: [] })).toBe(false);

    const markdown = await readFile(path.join(outDir, "halal-report.md"), "utf8");
    expect(markdown).toContain("private-cache (gitignored)");
    expect(markdown).toContain("node_modules (node_modules)");
  }, 60000);

  it("does not turn an unreadable folder that is not ignored into a skip", async () => {
    const root = await project();
    await write(root, "readable/.keep", "");
    await mkdir(path.join(root, "unreadable"), { recursive: true });
    await writeFile(path.join(root, "unreadable/file.md"), "text\n", "utf8");
    await chmod(path.join(root, "unreadable"), 0o000);

    try {
      // The fail-closed rule is unchanged: a folder the scan means to read and cannot is an error, not a skip.
      expect(() => scanProject(root)).toThrow(/Cannot scan .*unreadable/);
    } finally {
      await chmod(path.join(root, "unreadable"), 0o755);
    }
  }, 60000);
});
