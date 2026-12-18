import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// `resux halal verify-review` printed "Review approval verified successfully" for a project whose status is allowed -
// a project with no approval file and nothing to verify. A person reading that line believes a signed approval was
// checked and honoured; nothing was checked. The command has to say which of the two happened: no approval needed, or
// an approval verified.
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

function captureConsole(): { log: string[]; error: string[] } {
  const log: string[] = [];
  const error: string[] = [];
  vi.mocked(console.log).mockImplementation((...values: unknown[]) => {
    log.push(values.map(String).join(" "));
  });
  vi.mocked(console.error).mockImplementation((...values: unknown[]) => {
    error.push(values.map(String).join(" "));
  });
  return { log, error };
}

async function project(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-halal-verify-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name, private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>\n");
  return root;
}

/** A project the scan puts in review_required: a base64 blob whose bytes are not text is a review finding. */
async function reviewRequiredProject(): Promise<string> {
  const root = await project("review-required");
  const payload = Buffer.from("hidden content here", "utf16le").toString("base64");
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main>ok</main></template>\n<!-- data:text/plain;base64,${payload} -->\n`,
  );
  return root;
}

async function approve(root: string): Promise<void> {
  const policy = await loadProjectPolicy(root);
  const report = evaluateRules(scanProject(root), policy);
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

describe("resux halal verify-review says what it verified", () => {
  it("does not claim an approval was verified when the project needs none", async () => {
    const root = await project("allowed");
    const output = captureConsole();

    await expect(runHalalVerifyReview(root)).resolves.toBe(true);

    const printed = output.log.join("\n");
    expect(printed).not.toContain("verified");
    expect(printed).toContain("No review approval is needed");
    expect(printed).toContain("allowed");
  });

  it("still reports a verified approval when there was one to verify", async () => {
    const root = await reviewRequiredProject();
    await approve(root);
    const output = captureConsole();

    await expect(runHalalVerifyReview(root)).resolves.toBe(true);

    expect(output.log.join("\n")).toContain("Review approval verified successfully");
  });

  it("still reports a failed verification, and why", async () => {
    const root = await reviewRequiredProject();
    const output = captureConsole();

    await expect(runHalalVerifyReview(root)).resolves.toBe(false);

    expect(output.error.join("\n")).toContain("No review approval file found");
  });
});
