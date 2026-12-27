import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { generateHalalReport } from "../src/halal-core/report/generateHalalReport.js";
import { verifyReportSignature } from "../src/halal-core/report/verifyReport.js";
import type { HalalCheckResult } from "../src/halal-core/status.js";

// A dependency whose manifest the scan cannot read is judged by its name alone, so a description or a keyword the
// rules refuse is never seen. The build warned about that in its log while the signed report looked clean, and the
// report is the artifact a person actually checks. These cases pin the report: the JSON carries the counts, the
// human-readable report says it in words only when the counts differ, and the field is inside the signed payload.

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

/** A package installed under node_modules with its own manifest, which is what the scan reads. */
async function install(root: string, name: string): Promise<void> {
  await write(
    root,
    `node_modules/${name}/package.json`,
    JSON.stringify({ name, version: "1.0.0", description: "a plain utility", main: "index.js" }),
  );
  await write(root, `node_modules/${name}/index.js`, "module.exports = 1;\n");
}

async function project(manifest: Record<string, unknown>, installed: string[]): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-halal-dep-metadata-"));
  roots.push(root);
  await write(root, "package.json", JSON.stringify({ name: "dep-metadata-fixture", private: true, type: "module", ...manifest }));
  await write(root, "resux.config.ts", "export default defineResuxConfig({})\n");
  await write(root, "pages/index.vue", "<template><main>Home</main></template>\n");
  for (const name of installed) {
    await install(root, name);
  }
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

describe("dependency metadata coverage in the signed report", () => {
  it("records the gap in the JSON and says it in the human report", async () => {
    // dep-a is installed and read; dep-b is declared and not installed, so it is judged by its name alone.
    const root = await project({ dependencies: { "dep-a": "1.0.0", "dep-b": "1.0.0" } }, ["dep-a"]);
    const { written, markdown } = await report(root);

    expect(written.dependencyMetadata).toEqual({ declared: 2, read: 1 });
    expect(markdown).toContain("## Dependency Metadata");
    expect(markdown).toContain("1 of 2 declared packages had no manifest this scan could read");

    // The record is inside the signed payload: editing the count or deleting the field invalidates the report.
    expect(verifyReportSignature(written)).toBe(true);
    expect(verifyReportSignature({ ...written, dependencyMetadata: { declared: 2, read: 2 } })).toBe(false);
    const withoutField = { ...written } as HalalCheckResult & { dependencyMetadata?: unknown };
    delete withoutField.dependencyMetadata;
    expect(verifyReportSignature(withoutField)).toBe(false);
  }, 60000);

  it("says nothing in words when every declared manifest was read", async () => {
    const root = await project({ dependencies: { "dep-a": "1.0.0" }, devDependencies: { "dep-b": "1.0.0" } }, ["dep-a", "dep-b"]);
    const { written, markdown } = await report(root);

    expect(written.dependencyMetadata).toEqual({ declared: 2, read: 2 });
    expect(markdown).not.toContain("## Dependency Metadata");
  }, 60000);

  it("counts every manifest field the rules read, including optionalDependencies and peerDependencies", async () => {
    // All four fields reach the dependency rules now, so all four are counted: leaving optionalDependencies and
    // peerDependencies out of the count would claim the gate saw less than it does, and leaving them out of the scan -
    // which is what happened before - left a blocked package there invisible to the gate and to the report.
    const root = await project(
      {
        dependencies: { "dep-a": "1.0.0" },
        devDependencies: { "dep-b": "1.0.0" },
        optionalDependencies: { "dep-c": "1.0.0" },
        peerDependencies: { "dep-d": "1.0.0" },
      },
      ["dep-a", "dep-b", "dep-c", "dep-d"],
    );
    const { written, markdown } = await report(root);

    expect(written.dependencyMetadata).toEqual({ declared: 4, read: 4 });
    // Listed in the order npm gives the fields precedence: a package declared in two of them is recorded once, in the
    // first, and an optional entry overrides a plain dependency entry.
    expect(written.declaredDependencies).toEqual([
      { name: "dep-a", field: "dependencies", installed: true },
      { name: "dep-c", field: "optionalDependencies", installed: true },
      { name: "dep-b", field: "devDependencies", installed: true },
      { name: "dep-d", field: "peerDependencies", installed: true },
    ]);
    expect(markdown).not.toContain("## Dependency Metadata");
  }, 60000);

  it("leaves the field out when the project declares no dependencies", async () => {
    const root = await project({}, []);
    const { written } = await report(root);
    expect("dependencyMetadata" in written).toBe(false);
  }, 60000);
});
