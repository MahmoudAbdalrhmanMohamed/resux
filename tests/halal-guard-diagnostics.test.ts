import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { printBuiltOutputHitLocations } from "../src/halal-core/build-output-guard.js";
import { resolveProjectName } from "../src/halal-core/review/projectName.js";
import { describeReportSigningSecretProblem } from "../src/halal-core/report/signReport.js";
import { createReviewRequest } from "../src/halal-core/review/createReviewRequest.js";
import { verifyReviewApproval } from "../src/halal-core/review/verifyReviewApproval.js";
import { generateReviewSignature, type SignedReviewApproval } from "../src/halal-core/review/signedReviewFile.js";

// Assembled so this test file itself never contains the flagged word.
const WORD = ["c", "s", "a", "m"].join("");
// The shape a bundler gives a chunk: the word lands inside an eight-character content hash.
const HASH = `C3oC${WORD[0].toUpperCase()}${WORD.slice(1)}J`;
const SECRET = "review-secret-for-tests-at-least-32-chars";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function project(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-guard-diag-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  return root;
}

function collect(): { lines: string[]; log: (message: string) => void } {
  const lines: string[] = [];
  return { lines, log: (message: string) => { lines.push(message); } };
}

describe("built-output hit locations", () => {
  it("says a hit inside a generated name is generated, and masks the matched letters", async () => {
    const file = `.output/public/__resux/handlers/m2.mjs`;
    const root = await project({
      [file]: `export * from "../runtime/handlers/m2.${HASH}.mjs";\nexport { default } from "../runtime/handlers/m2.${HASH}.mjs";\n`,
    });
    const { lines, log } = collect();
    const located = printBuiltOutputHitLocations(root, { matchedFiles: [file], matchedSnippets: [WORD] }, log);

    const text = lines.join("\n");
    // Changed deliberately with the decision that nothing the scanner can see is excused: a hit inside a generated
    // name is counted like any other, so the file is no longer reported as generated-only.
    expect(located).toEqual({ located: 2, generatedOnly: false, unlocated: 0 });
    expect(text).toContain("in the file");
    expect(text).toContain("in written text");
    // The name is shown masked, so the report says where to look without repeating the letters.
    // The window comes from the file, not from the lowercased variant: a reader who searches for the variant's
    // spelling finds nothing.
    expect(text).toContain(`C3oC${"*".repeat(WORD.length)}J`);
    expect(text).not.toContain(WORD);
    expect(text).toContain(file);
  });

  it("says a hit in written text is written text", async () => {
    const file = `.output/server/index.mjs`;
    const root = await project({ [file]: `const note = "the ${WORD} policy";\n` });
    const { lines, log } = collect();
    const located = printBuiltOutputHitLocations(root, { matchedFiles: [file], matchedSnippets: [WORD] }, log);

    const text = lines.join("\n");
    expect(located).toEqual({ located: 1, generatedOnly: false, unlocated: 0 });
    expect(text).toContain("in written text");
    expect(text).not.toContain("generated name");
  });

  it("keeps the normalized-form note when there is no offset to point at", async () => {
    const file = `.output/server/index.mjs`;
    const root = await project({ [file]: `export default {};\n` });
    const { lines, log } = collect();
    const located = printBuiltOutputHitLocations(root, { matchedFiles: [file], matchedSnippets: [WORD] }, log);

    // Changed deliberately: a hit that no variant explains is unlocated, and an unlocated hit may not be excused, so
    // the file is not "generated only" any more. The old expectation recorded the looser behaviour.
    expect(located).toEqual({ located: 0, generatedOnly: false, unlocated: 1 });
    expect(lines.join("\n")).toContain("no offset in the file");
  });
});

describe("project name used for review approvals", () => {
  it("prefers a configured projectName", async () => {
    const root = await project({ "package.json": JSON.stringify({ name: "from-package" }) });
    expect(resolveProjectName(root, { projectName: "  configured name  " })).toBe("configured name");
  });

  it("falls back to the package.json name", async () => {
    const root = await project({ "package.json": JSON.stringify({ name: "from-package" }) });
    expect(resolveProjectName(root)).toBe("from-package");
  });

  it("falls back to the project directory name when there is no package.json", async () => {
    const root = await project({ "pages/index.vue": "<template><p>hi</p></template>" });
    expect(resolveProjectName(root)).toBe(path.basename(root));
  });

  it("writes the same name into the review request that verification compares against", async () => {
    const root = await project({
      "package.json": JSON.stringify({ name: "acme-app" }),
      "pages/index.vue": "<template><p>hi</p></template>",
      ".output/server/index.mjs": "export default {}",
    });
    const requestPath = createReviewRequest(root, {}, path.join(root, ".output"));
    const request = JSON.parse(await readFile(requestPath, "utf8")) as { projectName?: string; projectSample?: unknown };
    expect(request.projectName).toBe("acme-app");
    expect(resolveProjectName(root, {})).toBe(request.projectName);
    expect(request.projectSample).toMatchObject({
      authority: { kind: "sample", authoritative: false, canAllowOrBlockABuild: false },
      evidenceCoverage: { authoritative: false, kind: "sample", fileExcerptLimit: 100, translationLimit: 50 },
    });
    expect(request.projectSample).not.toHaveProperty("status");
  });

  it("accepts an approval signed under the resolved name when no projectName is configured", async () => {
    const root = await project({ "package.json": JSON.stringify({ name: "acme-app" }) });
    const evidenceHash = "sha256:abc123";
    const approval: Omit<SignedReviewApproval, "signature"> = {
      projectName: "acme-app",
      status: "allowed",
      reasons: "reviewed the generated-name hit",
      reviewerId: "reviewer@example.com",
      expires: new Date(Date.now() + 86_400_000).toISOString(),
      evidenceHash,
    };
    await writeFile(
      path.join(root, "halal-review-approval.json"),
      JSON.stringify({ ...approval, signature: generateReviewSignature(approval, SECRET) }),
    );

    // Before the fix the guard passed policy.projectName, which a default scaffold does not set,
    // so this approval could never be verified.
    expect(verifyReviewApproval(root, "review_required", { projectName: undefined, evidenceHash }).approved).toBe(false);
    expect(
      verifyReviewApproval(root, "review_required", {
        projectName: resolveProjectName(root, {}),
        evidenceHash,
        secret: SECRET,
      }),
    ).toEqual({ approved: true });
  });
});

describe("report signing secret diagnostics", () => {
  it("says nothing when the secret is absent", () => {
    expect(describeReportSigningSecretProblem(undefined)).toBeUndefined();
    expect(describeReportSigningSecretProblem("")).toBeUndefined();
  });

  it("names the variable and the length when the secret is too short", () => {
    const problem = describeReportSigningSecretProblem("x");
    expect(problem).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(problem).toContain("1 characters");
    expect(problem).toContain("32");
  });

  it("says nothing when the secret is long enough", () => {
    expect(describeReportSigningSecretProblem(SECRET)).toBeUndefined();
  });
});
