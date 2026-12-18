import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.ts";

// A deployment build needs RESUX_HALAL_REPORT_SIGNING_SECRET, and the artifact needs the same value again when it
// starts. A stranger met that as a red build and then as a red start on an artifact that had worked minutes earlier.
// The check says it before the build, so the requirement is visible while there is still time to set it once, in one
// place, for both.

const temps: string[] = [];
const envKeys = ["VERCEL", "RESUX_HALAL_REPORT_SIGNING_SECRET", "CI"] as const;
// The suite runs in CI, where the warning is deliberately quiet. Each case sets the CI variable it is about.
let ciBefore: string | undefined;
beforeEach(() => {
  ciBefore = process.env.CI;
  delete process.env.CI;
});

afterEach(async () => {
  process.exitCode = 0;
  for (const key of envKeys) {
    delete process.env[key];
  }
  if (ciBefore !== undefined) {
    process.env.CI = ciBefore;
  }
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function captureOutput(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

function captureStderr(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

async function createProject(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  temps.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "deploy-secret", private: true, dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  return root;
}

describe("the deployment signing secret in resux check", () => {
  it("warns that the build needs it and that start needs the same value", async () => {
    const root = await createProject("resux-check-secret-missing");
    // A deployment environment: the check has to reach the same conclusion the build will.
    process.env.VERCEL = "1";
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;

    const output = captureOutput();
    try {
      await runResuxCli(["check", root]);
    } finally {
      output.restore();
    }

    const printed = output.lines.join("\n");
    expect(printed).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
    expect(printed).toContain("deploys to");
    expect(printed).toContain("when it starts");
  }, 60000);

  it("says nothing about the secret when the project does not deploy anywhere", async () => {
    const root = await createProject("resux-check-secret-local");
    delete process.env.VERCEL;
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;

    const output = captureOutput();
    try {
      await runResuxCli(["check", root]);
    } finally {
      output.restore();
    }

    expect(output.lines.join("\n")).not.toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  }, 60000);

  it("says nothing when the secret is already set for the build", async () => {
    const root = await createProject("resux-check-secret-present");
    process.env.VERCEL = "1";
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "a-test-signing-secret-of-32-characters";

    const output = captureOutput();
    try {
      await runResuxCli(["check", root]);
    } finally {
      output.restore();
    }

    expect(output.lines.join("\n")).not.toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  }, 60000);

  it("never prints the secret itself, in the human output or in --json", async () => {
    const root = await createProject("resux-check-secret-value");
    process.env.VERCEL = "1";
    const secret = "a-deployment-secret-value-nobody-should-print";
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = secret;

    for (const args of [["check", root], ["check", root, "--json"]]) {
      const output = captureOutput();
      const errors = captureStderr();
      try {
        await runResuxCli(args);
      } finally {
        output.restore();
        errors.restore();
      }
      const printed = [...output.lines, ...errors.lines].join("\n");
      expect(printed).not.toContain(secret);
    }
  }, 60000);

  it("is quiet on a CI run, where the secret belongs to the CI secret store", async () => {
    const root = await createProject("resux-check-secret-ci");
    process.env.VERCEL = "1";
    process.env.CI = "true";
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;

    const output = captureOutput();
    try {
      await runResuxCli(["check", root]);
    } finally {
      output.restore();
    }

    // The build there fails with the guard's own message naming the secret; a warning on every CI run is a warning
    // nobody reads.
    expect(output.lines.join("\n")).not.toContain("RESUX_HALAL_REPORT_SIGNING_SECRET");
  }, 60000);

  it("names the length rule when the secret is too short for the build to accept", async () => {
    const root = await createProject("resux-check-secret-short");
    process.env.VERCEL = "1";
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "too-short";

    const output = captureOutput();
    try {
      await runResuxCli(["check", root]);
    } finally {
      output.restore();
    }

    const printed = output.lines.join("\n");
    expect(printed).toContain("at least 32");
    expect(printed).toContain("when it starts");
  }, 60000);
});
