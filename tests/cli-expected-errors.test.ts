import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { describeCliError, runResuxCli } from "../src/cli.ts";

// A condition the CLI can explain is a sentence, not a stack trace. These are the ones a stranger reaches in the first
// ten minutes with a typo: a flag that does not exist, a preset that does not exist, a PORT that is not a port. Each
// used to arrive as a Node traceback with the sentence somewhere inside it.

const temps: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  delete process.env.PORT;
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function captureStderr(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
    lines.push(values.map((value) => String(value)).join(" "));
  });
  return { lines, restore: () => spy.mockRestore() };
}

function stackFrames(text: string): string[] {
  return text.split("\n").filter((line) => /^\s+at /.test(line));
}

async function createProject(prefix: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  temps.push(root);
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "cli-errors", private: true, dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  return root;
}

describe("a condition the CLI can explain", () => {
  it("prints an unknown option as one sentence and exits 1", async () => {
    const root = await createProject("resux-unknown-option");
    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["build", root, "--nope"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(printed).toContain('Unknown option "--nope"');
    expect(stackFrames(printed)).toEqual([]);
    expect(printed).not.toContain("Error:");
    expect(process.exitCode).toBe(1);
  }, 60000);

  it("prints an unknown deploy preset as one sentence and exits 1", async () => {
    const root = await createProject("resux-unknown-preset");
    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["deploy", root, "--preset", "aws"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(printed).toContain('Unknown deploy preset "aws"');
    expect(stackFrames(printed)).toEqual([]);
    expect(process.exitCode).toBe(1);
  }, 60000);

  it("prints a PORT that is not a port as one sentence and exits 1", async () => {
    const root = await createProject("resux-bad-port");
    process.env.PORT = "eighty";
    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["check", root])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(printed).toContain("PORT must be an integer from 1 to 65535");
    expect(stackFrames(printed)).toEqual([]);
    expect(process.exitCode).toBe(1);
  }, 60000);

  it("keeps the stack for a failure the CLI did not plan for", () => {
    // The line between explained and unplanned is the type, not the message: an arbitrary failure keeps its stack,
    // because the stack is the only evidence for it.
    const printed = describeCliError(new TypeError("something inside the compiler")).join("\n");
    expect(printed).toContain("something inside the compiler");
    expect(stackFrames(printed).length).toBeGreaterThan(0);
  });

  it("names the package when a bare specifier cannot be resolved", () => {
    const missing = Object.assign(new Error("Cannot find package 'left-pad'"), { code: "ERR_MODULE_NOT_FOUND" });
    const printed = describeCliError(missing).join("\n");
    expect(printed).toContain('Cannot find the "left-pad" package');
    expect(printed).toContain("npm install left-pad");
    expect(stackFrames(printed)).toEqual([]);
  });

  it("keeps the stack when the unresolvable specifier is not a package", () => {
    // A relative path, an absolute path and a file URL are resolution failures too, and none of them is something a
    // reader can install. Naming "" as the package would be worse than the stack it replaced.
    for (const specifier of ["./nope.js", "/tmp/nope.mjs", "file:///tmp/nope.mjs"]) {
      const missing = Object.assign(new Error(`Cannot find module '${specifier}'`), { code: "MODULE_NOT_FOUND" });
      const printed = describeCliError(missing).join("\n");
      expect(printed).not.toContain("package from this project");
      expect(stackFrames(printed).length).toBeGreaterThan(0);
    }
  });

  it("keeps the stack under the sentence when --debug asks for it", async () => {
    const root = await createProject("resux-debug-stack");
    const stderr = captureStderr();
    try {
      await expect(runResuxCli(["build", root, "--debug", "--nope"])).resolves.toBeUndefined();
    } finally {
      stderr.restore();
    }

    const printed = stderr.lines.join("\n");
    expect(printed).toContain('Unknown option "--nope"');
    // The escape hatch: the sentence is still first, and the frames are there for whoever wants to see where it came
    // from.
    expect(stackFrames(printed).length).toBeGreaterThan(0);

    // --debug is per invocation, so the next command's failure is a sentence again.
    const next = captureStderr();
    try {
      await expect(runResuxCli(["build", root, "--nope"])).resolves.toBeUndefined();
    } finally {
      next.restore();
    }
    expect(stackFrames(next.lines.join("\n"))).toEqual([]);
  }, 60000);
});
