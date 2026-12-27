import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import type { HalalCheckResult } from "../src/halal-core/status.js";

// The dependency rules read dependencies and devDependencies only, so a blocked package declared in
// optionalDependencies or peerDependencies was judged neither by its name nor by its metadata - invisible to the gate
// and to the report that describes it. optionalDependencies are the real hole: they do install on the platforms they
// support, so they can ship. These cases declare a blocked package in each of those two fields alone and require the
// scan to stop the project, and they pin what the report says about where a package was declared and whether this tree
// installs it, because an optional package that never installs here is a finding a person has to see.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function write(root: string, file: string, contents: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), contents, "utf8");
}

async function project(manifest: Record<string, unknown>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-optional-peer-"));
  roots.push(root);
  await write(root, "package.json", JSON.stringify({ name: "optional-peer-fixture", private: true, type: "module", ...manifest }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "pages/index.vue", "<template><main>Home</main></template>\n");
  return root;
}

async function report(root: string): Promise<{ written: HalalCheckResult; markdown: string }> {
  const scanned = scanProject(root);
  const outDir = path.join(root, ".output");
  generateHalalReport(scanned, { projectType: "website" } as never, outDir);
  return {
    written: JSON.parse(await readFile(path.join(outDir, "halal-report.json"), "utf8")) as HalalCheckResult,
    markdown: await readFile(path.join(outDir, "halal-report.md"), "utf8"),
  };
}

describe("a blocked package declared only outside dependencies and devDependencies", () => {
  it("stops the project when it is declared in optionalDependencies alone", async () => {
    const root = await project({ optionalDependencies: { "casino-odds-calculator": "1.0.0" } });
    const { written } = await report(root);

    expect(written.status).toBe("blocked");
    expect(written.reasons.join("\n")).toContain("casino-odds-calculator");
  });

  it("stops the project when it is declared in peerDependencies alone", async () => {
    const root = await project({ peerDependencies: { "casino-odds-calculator": "1.0.0" } });
    const { written } = await report(root);

    expect(written.status).toBe("blocked");
    expect(written.reasons.join("\n")).toContain("casino-odds-calculator");
  });

  it("says which field each package came from and whether this tree installs it", async () => {
    const root = await project({
      dependencies: { "plain-dep": "1.0.0" },
      optionalDependencies: { "fsevents": "2.3.3" },
      peerDependencies: { "vue": "^3.5.0" },
    });
    const { written } = await report(root);

    expect(written.declaredDependencies).toEqual([
      { name: "plain-dep", field: "dependencies", installed: false },
      { name: "fsevents", field: "optionalDependencies", installed: false },
      { name: "vue", field: "peerDependencies", installed: false },
    ]);
    // Every declared package reaches the gate now, so the count covers all three rather than only the first.
    expect(written.dependencyMetadata?.declared).toBe(3);
  });

  it("names a declared package that does not install here in the human report", async () => {
    const root = await project({ optionalDependencies: { "fsevents": "2.3.3" } });
    const { markdown } = await report(root);

    expect(markdown).toContain("## Declared Packages That Do Not Install Here");
    expect(markdown).toContain("fsevents (optionalDependencies, not installed here)");
  });

  it("records an installed optional dependency as installed", async () => {
    const root = await project({ optionalDependencies: { "plain-dep": "1.0.0" } });
    await write(root, "node_modules/plain-dep/package.json", JSON.stringify({ name: "plain-dep", version: "1.0.0", description: "a plain utility" }));
    const { written } = await report(root);

    expect(written.declaredDependencies).toEqual([{ name: "plain-dep", field: "optionalDependencies", installed: true }]);
    expect(written.status).toBe("allowed");
  });
});
