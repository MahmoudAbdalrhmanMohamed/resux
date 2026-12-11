import { describe, expect, it, afterEach } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { scanDependencyMetadata } from "../src/halal-core/scanner/scanDependencies.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";

// A dependency that is installed but whose own manifest cannot be read contributes no description and no keywords, so
// the keyword rules judge it by its name alone. That is a third-party install, not a broken project, so it does not
// stop the build: it becomes a review finding naming that manifest, and a person decides. A dependency that is not
// installed at all still has nothing to judge and stays skipped.
const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(dependencies: Record<string, string>, installed: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-dep-manifest-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "page.vue"), "<template><main><p>home</p></main></template>\n");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0", dependencies }));
  for (const [name, manifest] of Object.entries(installed)) {
    const dir = path.join(root, "node_modules", name);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "package.json"), manifest);
  }
  return root;
}

describe("an installed dependency whose manifest cannot be read", () => {
  it("is reported for review naming the dependency's manifest instead of being judged by name alone", async () => {
    const root = await project({ "broken-pkg": "^1.0.0", "good-pkg": "^1.0.0" }, {
      "broken-pkg": '{ "name": "broken-pkg",, }',
      "good-pkg": JSON.stringify({ name: "good-pkg", description: "a plain helper", keywords: ["utility"] }),
    });

    const findings: { file: string; construct: string; snippet: string }[] = [];
    const metadata = scanDependencyMetadata(root, (finding) => findings.push(finding));

    // The readable dependency is still judged on what it says about itself.
    expect(metadata.map((entry) => entry.name)).toEqual(["good-pkg"]);
    expect(findings).toHaveLength(1);
    expect(findings[0].file).toBe("node_modules/broken-pkg/package.json");
    expect(findings[0].construct).toBe("dependency manifest the scanner could not read");
    // The exact parse message differs between Node versions; what matters is that the error is carried.
    expect(findings[0].snippet.length).toBeGreaterThan(0);
  }, 30_000);

  it("does not stop the build, and reaches the verdict as review_required naming the manifest", async () => {
    const root = await project({ "broken-pkg": "^1.0.0" }, { "broken-pkg": '{ "name": "broken-pkg",, }' });

    const scanned = scanProject(root);
    const report = evaluateRules(scanned, { projectName: "dep-manifest" });

    expect(report.status).toBe("review_required");
    expect(JSON.stringify(report)).toContain("node_modules/broken-pkg/package.json");
  }, 30_000);

  it("still skips a dependency that is not installed, with no finding", async () => {
    const root = await project({ "not-installed": "^1.0.0" }, {});

    const findings: { file: string; construct: string; snippet: string }[] = [];
    const metadata = scanDependencyMetadata(root, (finding) => findings.push(finding));

    expect(metadata).toEqual([]);
    expect(findings).toEqual([]);
    expect(scanProject(root).dynamicFindings).toEqual([]);
  }, 30_000);
});
