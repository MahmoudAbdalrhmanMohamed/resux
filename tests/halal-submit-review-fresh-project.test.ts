import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// `resux halal submit-review` is the command a project runs when the scan says review_required, and a project that has
// never been built is exactly the project that has just been scanned for the first time. createReviewRequest wrote
// halal-review-request.json into the build directory without creating it, so on a fresh scaffold - no `.resux` yet -
// the command died with ENOENT and a Node stack trace instead of writing the request. `resux halal report` already
// creates the directory it writes into; the request has to do the same.

const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

/** A real scaffolded app, made the way a person makes one, without installing dependencies. */
async function scaffold(): Promise<string> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "resux-halal-submit-review-"));
  roots.push(parent);
  const root = path.join(parent, "app");
  vi.spyOn(console, "log").mockImplementation(() => {});
  await runResuxCli(["init", root, "--no-install", "--yes"]);
  vi.restoreAllMocks();
  return root;
}

function captureConsole(): { log: string[]; error: string[]; restore: () => void } {
  const log: string[] = [];
  const error: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    log.push(values.map(String).join(" "));
  });
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    error.push(values.map(String).join(" "));
  });
  return {
    log,
    error,
    restore: () => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    },
  };
}

describe("resux halal submit-review on a project that has never been built", () => {
  it("writes the review request instead of failing on a missing build directory", async () => {
    const root = await scaffold();
    const output = captureConsole();
    try {
      await expect(runResuxCli(["halal", "submit-review", root])).resolves.toBeUndefined();
    } finally {
      output.restore();
    }

    expect(process.exitCode ?? 0).toBe(0);
    expect(output.error.join("\n")).not.toContain("ENOENT");
    const requestPath = path.join(root, ".resux", "halal-review-request.json");
    expect(output.log.join("\n")).toContain(requestPath);

    const request = JSON.parse(await readFile(requestPath, "utf8")) as {
      projectName?: string;
      projectType?: string;
      timestamp?: string;
    };
    // The name is the one the verifying side computes from the project, so the approval a reviewer signs is bound to
    // this project and not to a page title every scaffold shares.
    expect(request.projectName).toBe(JSON.parse(await readFile(path.join(root, "package.json"), "utf8")).name);
    expect(request.projectType).toBeTruthy();
    expect(Number.isFinite(Date.parse(request.timestamp ?? ""))).toBe(true);
  }, 120_000);
});
