import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.js";

// `resux halal report` used to print "Generated signed report" while it always wrote an unauthenticated checksum:
// runHalalReport called generateHalalReport with no options, so a configured RESUX_HALAL_REPORT_SIGNING_SECRET was
// ignored. These tests drive the real CLI on a real scaffold, because the command's output is the guarantee a reader
// has to be able to trust.

class ExitCalled extends Error {
  constructor(public code: unknown) {
    super(`exit ${String(code)}`);
  }
}

const roots: string[] = [];
const originalEnv = { ...process.env };

beforeEach(() => {
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  delete process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED;
});

afterEach(async () => {
  process.env = { ...originalEnv };
  process.exitCode = 0;
  vi.restoreAllMocks();
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(): Promise<string> {
  const parent = await mkdtemp(path.join(os.tmpdir(), "resux-halal-report-"));
  roots.push(parent);
  const root = path.join(parent, "app");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  await runResuxCli(["init", root, "--no-install", "--yes"]);
  log.mockRestore();
  return root;
}

function captureConsole(): { log: string[]; warn: string[]; error: string[]; restore: () => void } {
  const log: string[] = [];
  const warn: string[] = [];
  const error: string[] = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...values: unknown[]) => {
    log.push(values.map(String).join(" "));
  });
  const warnSpy = vi.spyOn(console, "warn").mockImplementation((...values: unknown[]) => {
    warn.push(values.map(String).join(" "));
  });
  const errorSpy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    error.push(values.map(String).join(" "));
  });
  return {
    log,
    warn,
    error,
    restore: () => {
      logSpy.mockRestore();
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    },
  };
}

async function report(appRoot: string): Promise<{
  output: { log: string[]; warn: string[]; error: string[]; restore: () => void };
  signature?: string;
}> {
  const output = captureConsole();
  try {
    await runResuxCli(["halal", "report", appRoot]);
  } finally {
    output.restore();
  }
  const reportPath = path.join(appRoot, ".resux", "halal-report.json");
  const signature = existsSync(reportPath)
    ? (JSON.parse(await readFile(reportPath, "utf8")) as { signature?: string }).signature
    : undefined;
  return { output, signature };
}

describe("resux halal report says what it actually signed", () => {
  it("writes an unauthenticated checksum when no secret is configured, and says so", async () => {
    const root = await scaffold();
    const { output, signature } = await report(root);

    expect(signature?.startsWith("sha256:")).toBe(true);
    expect(output.log.join("\n")).toContain("Generated report at");
    expect(output.log.join("\n")).toContain("unauthenticated checksum");
    expect(output.log.join("\n")).not.toContain("Generated signed report");
    expect(output.warn.join("\n")).toContain("not authenticated");
  }, 120_000);

  it("signs with a configured secret, and labels the signature as an authenticated HMAC", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "report-signing-secret-0123456789abcdef";
    const root = await scaffold();
    const { output, signature } = await report(root);

    expect(signature?.startsWith("hmac-sha256:")).toBe(true);
    expect(output.log.join("\n")).toContain("authenticated HMAC");
    expect(output.warn.join("\n")).not.toContain("not authenticated");
    // A secret in the environment signs the report but does not make authentication a requirement: the build guard
    // records the requirement from policy/env only, and this command has to write the same artifact it would.
    const written = JSON.parse(await readFile(path.join(root, ".resux", "halal-report.json"), "utf8"));
    expect(written.requireAuthenticated).toBe(false);
  }, 120_000);

  it("refuses a secret shorter than the floor instead of falling back to a checksum", async () => {
    process.env.RESUX_HALAL_REPORT_SIGNING_SECRET = "too-short";
    const root = await scaffold();
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);
    const output = captureConsole();
    try {
      await expect(runResuxCli(["halal", "report", root])).rejects.toThrow("exit");
    } finally {
      output.restore();
    }

    expect(output.error.join("\n")).toContain("at least 32");
    expect(existsSync(path.join(root, ".resux", "halal-report.json"))).toBe(false);
  }, 120_000);

  it("refuses when report authentication is required and no secret is set", async () => {
    process.env.RESUX_HALAL_REPORT_REQUIRE_AUTHENTICATED = "true";
    const root = await scaffold();
    vi.spyOn(process, "exit").mockImplementation(((code: number) => {
      throw new ExitCalled(code);
    }) as never);
    const output = captureConsole();
    try {
      await expect(runResuxCli(["halal", "report", root])).rejects.toThrow("exit");
    } finally {
      output.restore();
    }

    expect(output.error.join("\n")).toContain("RESUX_HALAL_REPORT_SIGNING_SECRET is not set");
    expect(existsSync(path.join(root, ".resux", "halal-report.json"))).toBe(false);
  }, 120_000);
});
