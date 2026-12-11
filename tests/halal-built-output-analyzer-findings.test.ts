import { describe, expect, it, afterEach, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// The built-output pass is the one verdict path that used to leave the analyzer-failure reporter off, so a file in
// .output that could be read but not analyzed threw instead of becoming a review finding. It now collects those
// failures in their own list, which is carried into the verdict, and the dynamic-construct check stays off there.
vi.mock("typescript", async (importOriginal) => {
  const actual = await importOriginal<typeof import("typescript")>();
  return {
    ...actual,
    default: { ...actual.default, createSourceFile: () => { throw new Error("analyzer failed"); } },
    createSourceFile: () => { throw new Error("analyzer failed"); },
  };
});

// The text filter uses the same parser, and it is not what this test is about: pass text through so the analyzer's
// own failure is the one under test.
vi.mock("../src/halal-core/scanner/frameworkOwnLines.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/halal-core/scanner/frameworkOwnLines.js")>();
  return { ...actual, withoutFrameworkOwnLiterals: (text: string) => text };
});

const { scanBuiltOutputParts, withBuiltOutputReviewPolicy } = await import("../src/halal-core/scanner/scanBuiltOutput.js");
const { enforceBuiltOutputGuard } = await import("../src/halal-core/enforce.js");
const { evaluateRules } = await import("../src/halal-core/rules/defaultBlockedRules.js");

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

// The text is deliberately ordinary: nothing in it trips a keyword rule, so the only thing that can make this build
// fail is the analyzer failure being carried into the verdict. That is what makes the guard test discriminating.
const BENIGN_SOURCE = 'const greeting = "hello" + " " + "world";\nrender(greeting);\n';

async function builtProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-output-analyzer-"));
  roots.push(root);
  const server = path.join(root, ".output", "server");
  await mkdir(server, { recursive: true });
  await writeFile(path.join(server, "index.mjs"), BENIGN_SOURCE);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "probe-app", version: "0.0.0" }));
  return root;
}

describe("a file in the built output the analyzers cannot read", () => {
  it("is collected as a finding naming the file instead of throwing", async () => {
    const root = await builtProject();

    const scan = scanBuiltOutputParts(root);
    expect(scan.analyzerFindings).toHaveLength(1);
    // The label is the path relative to the project, the same shape as every other scan result.
    expect(scan.analyzerFindings[0].file).toBe(".output/server/index.mjs");
    expect(scan.analyzerFindings[0].snippet).toContain("the string expressions could not be analyzed (analyzer failed)");
  }, 30_000);

  it("reaches the verdict as review_required naming the file, with the construct check still off", async () => {
    const root = await builtProject();
    const scan = scanBuiltOutputParts(root);

    // The verdict shape enforce.ts builds for the built-output pass, carrying the analyzer findings.
    const report = evaluateRules(
      {
        routes: [],
        pages: [],
        components: [],
        apiRoutes: [],
        metadata: {},
        envNames: [],
        dependencies: {},
        i18nWords: [],
        contentTexts: scan.appTexts,
        endpoints: [],
        allowedData: { applied: [], rejected: [] },
        dynamicFindings: scan.analyzerFindings,
      },
      // The same policy clone enforce.ts applies, which is what turns a hit into review rather than a block.
      withBuiltOutputReviewPolicy({} as never),
    );

    expect(report.status).toBe("review_required");
    expect(JSON.stringify(report)).toContain(".output/server/index.mjs");
  }, 30_000);

  it("does not turn the dynamic-construct check on for the built-output pass", async () => {
    const root = await builtProject();

    const scan = scanBuiltOutputParts(root);
    // Only the analyzer failure is recorded; a construct the check would otherwise flag is not looked for here.
    expect(scan.analyzerFindings.every((finding) => finding.construct === "source the analyzer could not read")).toBe(true);
  }, 30_000);
});

// The guard returns early when the built output produced no text at all and no dependency text, on the reasoning that
// any file producing an analyzer finding also produces a scan result. That reasoning is what keeps a finding from being
// swallowed, so it is pinned here rather than remembered: a file with no text sits next to the file the analyzer fails
// on, and the finding still has to reach the verdict.
describe("the built-output guard's empty-output early return", () => {
  it("still fails the build when the file the analyzer fails on is the only file in the output", async () => {
    const root = await builtProject();

    const codes: number[] = [];
    const errors: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    try {
      await enforceBuiltOutputGuard(root);
    } catch (error) {
      if (!/^exit /.test((error as Error).message)) throw error;
    }

    expect(codes).toEqual([1]);
    expect(errors.join("\n")).toContain(".output/server/index.mjs");
  }, 30_000);

  it("still fails the build for an analyzer failure when the output also holds a file with no text", async () => {
    const root = await builtProject();
    await writeFile(path.join(root, ".output", "server", "empty.mjs"), "");

    const scan = scanBuiltOutputParts(root);
    // The analyzer fails on every file in this harness, so both are recorded; what matters is that the file with no
    // text did not take the finding for the file with text with it.
    expect(scan.analyzerFindings.map((finding) => finding.file)).toContain(".output/server/index.mjs");

    const codes: number[] = [];
    const errors: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    try {
      await enforceBuiltOutputGuard(root);
    } catch (error) {
      if (!/^exit /.test((error as Error).message)) throw error;
    }

    expect(codes).toEqual([1]);
    expect(errors.join("\n")).toContain(".output/server/index.mjs");
  }, 30_000);
});

describe("the built-output guard", () => {
  it("stops the build for the review the analyzer failure needs, naming the file and printing the evidence hash", async () => {
    const root = await builtProject();

    const codes: number[] = [];
    const errors: string[] = [];
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      codes.push(code ?? 0);
      throw new Error(`exit ${code ?? 0}`);
    }) as never);
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });

    try {
      await enforceBuiltOutputGuard(root);
    } catch (error) {
      if (!/^exit /.test((error as Error).message)) throw error;
    }

    const printed = errors.join("\n");
    expect(codes).toEqual([1]);
    expect(printed).toContain(".output/server/index.mjs");
    expect(printed).toContain("review_required");
    expect(printed).toMatch(/evidence hash \S{8,}/);
  }, 30_000);
});
