import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runHalalCheck } from "../src/halal-core/cli/check.js";
import { runHalalVerifyReview } from "../src/halal-core/cli/verifyReview.js";
import { loadProjectPolicy } from "../src/halal-core/config.js";
import { evaluateRules } from "../src/halal-core/rules/defaultBlockedRules.js";
import { scanProject } from "../src/halal-core/scanner/scanProject.js";
import { resolveProjectName } from "../src/halal-core/review/projectName.js";
import {
  createReviewEvidenceHash,
  generateReviewSignature,
  type SignedReviewApproval,
} from "../src/halal-core/review/signedReviewFile.js";

// `resux halal check` and `resux halal verify-review` called verifyReviewApproval with two arguments while the
// verifier requires the project name and the evidence hash, so review_required always failed in the CLI with "requires
// the current project name" and no approval could ever be honoured, even one the build guard accepts for the same tree.
// These cases drive the two commands against a project that really does come out review_required.
const REVIEW_SECRET = "resux-test-review-signing-secret-at-least-32-characters";
const roots: string[] = [];

beforeEach(() => {
  process.env.RESUX_HALAL_REVIEW_SIGNING_SECRET = REVIEW_SECRET;
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  delete process.env.RESUX_HALAL_REVIEW_SIGNING_SECRET;
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function reviewRequiredProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-review-approval-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "review-approval", private: true, type: "module" }));
  // A base64 blob whose decoded bytes are not text is a review finding rather than a silent placeholder.
  const payload = Buffer.from("hidden content here", "utf16le").toString("base64");
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main>ok</main></template>\n<!-- data:text/plain;base64,${payload} -->\n`);
  return root;
}

/** The same project, with the uninspected bytes arriving as a bare base64 run instead of a data URI. */
async function reviewRequiredProjectWithBinaryRun(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-review-approval-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "review-approval", private: true, type: "module" }));
  const payload = Buffer.from("hidden content here and more of it ".repeat(12), "utf16le").toString("base64");
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main>ok</main></template>\n<!-- token ${payload} end -->\n`);
  return root;
}

async function approve(root: string): Promise<void> {
  const policy = await loadProjectPolicy(root);
  const scanned = scanProject(root);
  const report = evaluateRules(scanned, policy);
  expect(report.status).toBe("review_required");
  const approval: Omit<SignedReviewApproval, "signature"> = {
    projectName: resolveProjectName(root, policy) ?? "",
    status: "allowed",
    reasons: "Reviewed by a human, content is acceptable in context.",
    reviewerId: "reviewer@example.com",
    expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    evidenceHash: createReviewEvidenceHash(report),
  };
  await writeFile(
    path.join(root, "halal-review-approval.json"),
    JSON.stringify({ ...approval, signature: generateReviewSignature(approval, REVIEW_SECRET) }, null, 2),
  );
}

describe("the halal CLI honours a signed review approval", () => {
  it("fails a review_required project with no approval, and passes it once the approval is in place", async () => {
    const root = await reviewRequiredProject();

    expect(await runHalalCheck(root, root)).toBe(false);

    await approve(root);

    expect(await runHalalCheck(root, root)).toBe(true);
  }, 30_000);

  it("does the same for a binary run outside a data URI, which is now a finding too", async () => {
    const root = await reviewRequiredProjectWithBinaryRun();

    expect(await runHalalCheck(root, root)).toBe(false);

    await approve(root);

    expect(await runHalalCheck(root, root)).toBe(true);
  }, 30_000);

  it("verify-review accepts the same approval the check accepts", async () => {
    const root = await reviewRequiredProject();
    await approve(root);

    expect(await runHalalVerifyReview(root)).toBe(true);
  }, 30_000);

  it("refuses an approval once the scanned content changed under it", async () => {
    const root = await reviewRequiredProject();
    await approve(root);

    // The approval was signed for one scan. Adding offending content after the review means the hash it carries no
    // longer describes what is in the tree, so both commands have to refuse it rather than honour a review of
    // something else.
    const payload = Buffer.from("content nobody reviewed", "utf16le").toString("base64");
    await writeFile(path.join(root, "pages", "added.vue"), `<template><main>ok</main></template>\n<!-- data:text/plain;base64,${payload} -->\n`);

    expect(await runHalalCheck(root, root)).toBe(false);
    expect(await runHalalVerifyReview(root)).toBe(false);
  }, 30_000);

  it("still refuses an approval signed for a different project", async () => {
    const root = await reviewRequiredProject();
    await approve(root);
    const approvalPath = path.join(root, "halal-review-approval.json");
    const approval = JSON.parse(await (await import("node:fs/promises")).readFile(approvalPath, "utf8"));
    const renamed = { ...approval, projectName: "some-other-project" };
    delete renamed.signature;
    await writeFile(approvalPath, JSON.stringify({ ...renamed, signature: generateReviewSignature(renamed, REVIEW_SECRET) }));

    // Both commands read the approval through their own call site, so each one has to refuse it.
    expect(await runHalalCheck(root, root)).toBe(false);
    expect(await runHalalVerifyReview(root)).toBe(false);
  }, 30_000);
});
