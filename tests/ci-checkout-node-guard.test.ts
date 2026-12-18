import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The checkout retry runs `node` before actions/setup-node. The order is forced: a repository that could not be cloned
// cannot provide the node version to set up. That leaves the retry depending on whatever node the runner image happens
// to ship, and on the day an image drops it the retry fails - and a bare "command not found" there reads like the clone
// failure the retry exists to clear. So the step checks node first and says what is actually wrong. These tests run the
// step's own script, with no node on PATH, and require the named failure.
const WORKFLOWS = [".github/workflows/ci.yml", ".github/workflows/macos-portability.yml"];
const INVOCATION = 'node "$RUNNER_TEMP/ci-checkout-retry.mjs"';
const POSIX = process.platform !== "win32";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

/** The `run:` script of every step in a workflow that runs the checkout retry. */
async function retrySteps(file: string): Promise<string[]> {
  const text = await readFile(file, "utf8");
  const steps: string[] = [];
  for (const block of text.split(/\n {6}- /)) {
    if (!block.includes(INVOCATION)) continue;
    const run = block.split(/\n {8}run: \|\n/)[1];
    if (run === undefined) continue;
    // The block ends at the next line that is not part of the script (a step key is indented less than the script).
    steps.push(run.split(/\n {6}\S/)[0]);
  }
  return steps;
}

describe("the checkout retry step and the node it assumes", () => {
  it("checks for node before using it, in every step that retries a clone", async () => {
    for (const workflow of WORKFLOWS) {
      const steps = await retrySteps(workflow);
      expect(steps.length, `${workflow} has no checkout retry step`).toBeGreaterThan(0);
      for (const script of steps) {
        const check = script.indexOf("command -v node");
        const use = script.indexOf(INVOCATION);
        expect(check, `${workflow}: the step runs node without checking it exists`).toBeGreaterThan(-1);
        expect(check, `${workflow}: the node check comes after the node it guards`).toBeLessThan(use);
      }
    }
  }, 30_000);

  // The step is a shell script for the ubuntu and macOS runners; on Windows the runner's shell is not this one, and the
  // static check above still covers the guard there. Only the way this test executes the script is POSIX.
  it.skipIf(!POSIX)("says the runner image has no node, instead of failing as a clone error", async () => {
    const [script] = await retrySteps(WORKFLOWS[0]);
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-node-guard-"));
    roots.push(root);
    const emptyBin = path.join(root, "bin");
    await mkdir(emptyBin, { recursive: true });

    // An empty PATH is the runner image that ships no node, and no curl either: if the check were missing, the script
    // would die on the download with "curl: command not found", which is the confusion this check exists to prevent.
    // The absolute path, because the child's PATH is the empty one: a bare "bash" would not be found either, and the
    // test would prove the harness rather than the step.
    const result = spawnSync("/bin/bash", ["-c", script], {
      env: { PATH: emptyBin, RUNNER_TEMP: root, HOME: root },
      encoding: "utf8",
    });

    expect(result.status).toBe(1);
    // The step prints through `::error::`, which the runner reads from stdout.
    expect(`${result.stdout}${result.stderr}`).toContain("has no node on PATH");
    expect(result.stderr).not.toContain("command not found");
  }, 30_000);
});
