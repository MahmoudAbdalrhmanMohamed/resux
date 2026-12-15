import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runResuxCli } from "../src/cli.js";

// The creator writes its own answers: an unknown flag, a template name that does not exist, a target directory it
// refuses to empty. Each one is a sentence, and each entry point used to await the creator bare, so the sentence arrived
// with a Node stack trace under it. Three entry points exist - the resux CLI's `init`, the standalone create bin, and
// the published create-resuxjs wrapper - and all three are covered here.

const repoRoot = path.resolve(import.meta.dirname, "..");
const UNKNOWN_FLAG = 'Unknown option "--bogus"';

const temps: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const dir of temps.splice(0, temps.length)) {
    await rm(dir, { recursive: true, force: true });
  }
});

function stackFrames(text: string): string[] {
  return text.split("\n").filter((line) => /^\s+at /.test(line));
}

describe("an error from the creator at an entry point", () => {
  it("is one message and exit 1 from `resux init`, not a stack", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...values: unknown[]) => {
      errors.push(values.map((value) => String(value)).join(" "));
    });
    try {
      // The command has to answer, not throw: runResuxCli is what src/bin.ts awaits.
      await expect(runResuxCli(["init", "--bogus"])).resolves.toBeUndefined();
    } finally {
      spy.mockRestore();
    }

    const printed = errors.join("\n");
    expect(printed).toContain(UNKNOWN_FLAG);
    expect(stackFrames(printed)).toEqual([]);
    expect(printed).not.toContain("Error:");
    expect(process.exitCode).toBe(1);
  });

  it("is one message and exit 1 from the standalone create bin, not a stack", async () => {
    const bin = path.join(repoRoot, "dist", "create-bin.js");
    expect(existsSync(bin), "dist/create-bin.js is missing: run `npm run build` before the tests").toBe(true);

    const dir = await mkdtemp(path.join(os.tmpdir(), "resux-create-bin-"));
    temps.push(dir);
    const result = spawnSync(process.execPath, [bin, "--bogus"], { cwd: dir, encoding: "utf8" });
    const printed = `${result.stdout ?? ""}${result.stderr ?? ""}`;

    expect(result.status).toBe(1);
    expect(printed).toContain(UNKNOWN_FLAG);
    expect(stackFrames(printed)).toEqual([]);
    expect(printed).not.toContain("Error:");
  });

  it("is one message and exit 1 from the published create-resuxjs wrapper, not a stack", async () => {
    // The wrapper resolves `resuxjs/create` through createRequire, so it is run the way an installed package is: from
    // its own directory, with the framework reachable from a node_modules beside it.
    const dir = await mkdtemp(path.join(os.tmpdir(), "resux-create-wrapper-"));
    temps.push(dir);
    await copyFile(path.join(repoRoot, "packages", "create-resuxjs", "index.js"), path.join(dir, "index.js"));
    await mkdir(path.join(dir, "node_modules"), { recursive: true });
    await symlink(repoRoot, path.join(dir, "node_modules", "resuxjs"), "dir");

    const result = spawnSync(process.execPath, [path.join(dir, "index.js"), "--bogus"], { cwd: dir, encoding: "utf8" });
    const printed = `${result.stdout ?? ""}${result.stderr ?? ""}`;

    expect(result.status).toBe(1);
    expect(printed).toContain(UNKNOWN_FLAG);
    expect(stackFrames(printed)).toEqual([]);
    expect(printed).not.toContain("Error:");
  }, 30000);
});
