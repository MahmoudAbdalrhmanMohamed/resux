import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  findApplicationRootFromModule,
  findShippedConfigFromModule,
  loadProjectPolicy,
  recordBuildPolicyProvenance,
} from "../src/halal-core/config.js";
import { enforceProductionServerGuard } from "../src/halal-core/enforce.js";
import { generateReportChecksum } from "../src/halal-core/report/signReport.js";

// A netlify deploy of 1.20.0 started its function and then failed every request, because the function-preset layout was
// read as if it were the node one. The function ships its build directory inside itself:
//
//   <app>/.netlify/functions-internal/server/{server.mjs, chunks/, .resux/{halal-report.json, server/{config.mjs,...}}}
//
// The directory above that is the platform's, not the app's. These cases pin the two resolutions that were wrong: the
// application root, and where the shipped policy config is looked for. Both are asserted on the layout, not on a string.

const roots: string[] = [];
async function functionPresetArtifact(options: { provenance?: boolean } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fn-artifact-"));
  roots.push(root);
  const functionRoot = path.join(root, ".netlify", "functions-internal", "server");
  const buildDir = path.join(functionRoot, ".resux");
  const serverDir = path.join(buildDir, "server");
  await mkdir(path.join(serverDir, "chunks", "raw"), { recursive: true });
  await mkdir(path.join(functionRoot, "chunks", "raw"), { recursive: true });
  // The shipped config is a compiled one: `export default <JSON>`, which is the shape readShippedConfigFile reads.
  await writeFile(path.join(serverDir, "config.mjs"), 'export default {"halal":{"strict":true}};\n', "utf8");
  await writeFile(path.join(serverDir, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
  await writeFile(path.join(functionRoot, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
  await writeFile(path.join(functionRoot, "server.mjs"), "export { default } from './main.mjs';\n", "utf8");
  await writeFile(path.join(functionRoot, "main.mjs"), "export default () => {};\n", "utf8");
  await writeFile(path.join(buildDir, "halal-report.json"), JSON.stringify({ reportFormat: 2, requireAuthenticated: false, status: "allowed" }), "utf8");
  if (options.provenance !== false) {
    recordBuildPolicyProvenance(root, serverDir);
  }
  return { root, functionRoot, buildDir, serverDir };
}

describe("a function-preset artifact resolves its own layout", () => {
  it("takes the server directory that carries .resux as the application root", async () => {
    const { functionRoot } = await functionPresetArtifact();
    // Started from the function directory, which is what the bundled handler does.
    expect(findApplicationRootFromModule(functionRoot)).toBe(functionRoot);
    // Started from the installed package inside it, which is what a function with node_modules does.
    expect(findApplicationRootFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"))).toBe(functionRoot);
  });

  it("keeps the node preset's application root one level above .output", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-node-artifact-"));
    roots.push(root);
    const serverDir = path.join(root, ".output", "server");
    await mkdir(path.join(serverDir, "chunks", "raw"), { recursive: true });
    await writeFile(path.join(serverDir, "index.mjs"), "export default () => {};\n", "utf8");
    await writeFile(path.join(serverDir, "chunks", "raw", "config.mjs"), "export default {};\n", "utf8");
    expect(findApplicationRootFromModule(serverDir)).toBe(root);
  });

  it("finds the shipped policy config inside the function, not above it", async () => {
    const { functionRoot, serverDir } = await functionPresetArtifact();
    const found = findShippedConfigFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"), [".output", ".resux"]);
    expect(found.kind).toBe("found");
    expect(found.kind === "found" && found.file).toBe(path.join(serverDir, "config.mjs"));
  });

  it("does not read the nested directory as the artifact without the build's provenance", async () => {
    const { functionRoot } = await functionPresetArtifact({ provenance: false });
    const found = findShippedConfigFromModule(path.join(functionRoot, "node_modules", "resuxjs", "dist", "halal-core"), [".output", ".resux"]);
    // The shape test still sees a build output, and without the record it is refused rather than read.
    expect(found.kind).toBe("unverified");
  });
});

// The guard's answer must not depend on which preset laid the artifact out. These cases hold the same report in the two
// layouts the presets write - the function's own `.resux`, and the build directory a node deploy ships - and require the
// same three answers in both: a good report starts, a tampered one is refused, an absent one is refused.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const reportBody = () => ({
  status: "allowed",
  riskLevel: "low",
  categories: [],
  confidence: 1,
  reasons: [],
  matchedFiles: [],
  matchedSnippets: [],
  recommendedAction: "None",
  createdDate: new Date().toISOString(),
});

describe("the Halal guard reads the layout each preset writes", () => {
  let tempDir: string;
  const originalEnv = { ...process.env };

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "resux-guard-layouts-"));
    roots.push(tempDir);
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
    delete process.env.RESUX_HALAL_ALLOW_UNVERIFIABLE_REPORT;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  const layouts = [
    ["function preset", path.join("netlify", "functions-internal", "server", ".resux")],
    ["node preset", path.join(".output")],
  ] as const;

  for (const [label, relative] of layouts) {
    it(`starts on a good report in the ${label} layout, and names the file it read`, async () => {
      const outDir = path.join(tempDir, relative);
      await mkdir(outDir, { recursive: true });
      const report = reportBody();
      await writeFile(path.join(outDir, "halal-report.json"), JSON.stringify({ ...report, signature: generateReportChecksum(report) }), "utf8");

      expect(() => enforceProductionServerGuard(outDir)).not.toThrow();
      expect(vi.mocked(console.log).mock.calls.map((call) => String(call[0])).join("\n"))
        .toContain(path.join(outDir, "halal-report.json"));
    });

    it(`refuses a report edited after the build in the ${label} layout`, async () => {
      const outDir = path.join(tempDir, relative);
      await mkdir(outDir, { recursive: true });
      const report = reportBody();
      await writeFile(path.join(outDir, "halal-report.json"), JSON.stringify({ ...report, signature: generateReportChecksum(report) }), "utf8");
      const edited = JSON.parse(await readFile(path.join(outDir, "halal-report.json"), "utf8"));
      edited.recommendedAction = "None, edited after the build";
      await writeFile(path.join(outDir, "halal-report.json"), JSON.stringify(edited), "utf8");

      expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
      expect(vi.mocked(console.error).mock.calls.map((call) => String(call[0])).join("\n")).toContain("modified after the build");
    });

    it(`refuses an artifact with no report at all in the ${label} layout`, async () => {
      const outDir = path.join(tempDir, relative);
      await mkdir(outDir, { recursive: true });

      expect(() => enforceProductionServerGuard(outDir)).toThrow(ExitCalled);
      const errors = vi.mocked(console.error).mock.calls.map((call) => String(call[0])).join("\n");
      expect(errors).toContain("report file is missing");
      expect(errors).toContain(path.join(outDir, "halal-report.json"));
    });
  }
});

// A project that has been built keeps its last build's compiled config under its own build directory, with the
// provenance record that build wrote. When the framework is installed where npm puts it, `<app>/node_modules/resuxjs`,
// the lookup walks up to the app root and finds that copy. It is not the policy of the tree the process is running
// from: the project's own config is, and a policy tightened in the source after a build must apply at once rather than
// at the next build. These cases are that shape, both ways a project can declare its policy.

describe("a source tree that has been built keeps its own policy", () => {
  async function builtSourceTree(config: { name: string; body: string }, built: string) {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-built-source-"));
    roots.push(root);
    await writeFile(path.join(root, config.name), config.body, "utf8");
    const serverDir = path.join(root, ".resux", "server");
    await mkdir(path.join(serverDir, "chunks", "raw"), { recursive: true });
    await writeFile(path.join(serverDir, "config.mjs"), `export default ${built};\n`, "utf8");
    recordBuildPolicyProvenance(root, serverDir);
    // The framework where npm puts it, so the walk starts inside the project and climbs to the app root.
    const moduleDir = path.join(root, "node_modules", "resuxjs", "dist", "halal-core");
    await mkdir(moduleDir, { recursive: true });
    return { root, moduleDir, serverDir };
  }

  it("reads resux.config.ts rather than the last build's compiled config", async () => {
    const { root, moduleDir } = await builtSourceTree(
      { name: "resux.config.ts", body: 'export default { halalAI: { runtimeScanMaxCharacters: 2_000_000 }, projectType: "ecommerce" };\n' },
      '{"halalAI":{"runtimeScanMaxCharacters":500000},"projectType":"blog"}',
    );

    const policy = await loadProjectPolicy(root, { moduleDir });
    expect(policy.halalAI?.runtimeScanMaxCharacters).toBe(2_000_000);
    expect(policy.projectType).toBe("ecommerce");
  });

  it("reads resux.halal.config.ts rather than the last build's compiled config", async () => {
    const { root, moduleDir } = await builtSourceTree(
      { name: "resux.halal.config.ts", body: 'export default { halalAI: { runtimeScanMaxCharacters: 3_000_000 } };\n' },
      '{"halalAI":{"runtimeScanMaxCharacters":500000}}',
    );

    const policy = await loadProjectPolicy(root, { moduleDir });
    expect(policy.halalAI?.runtimeScanMaxCharacters).toBe(3_000_000);
  });
});
