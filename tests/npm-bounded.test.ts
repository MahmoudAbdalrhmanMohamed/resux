// The bound on an npm invocation, and what a timed-out write means.
//
// The publish job's budget has to cover every wait it runs, and an npm command is a wait: `npm view` with fetch flags
// still took 50 seconds against a registry that accepted the connection and never answered. Every registry npm call in
// the workflow goes through scripts/npm-bounded.mjs, so this covers the bound itself and the two answers it can give
// after a write times out - it landed, or it did not - using a stand-in npm rather than the real one.

import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const scriptPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "npm-bounded.mjs");

function fakeNpm(body: string) {
  const dir = mkdtempSync(path.join(tmpdir(), "fake-npm-"));
  const file = path.join(dir, "npm");
  writeFileSync(file, `#!/bin/sh\n${body}\n`, "utf8");
  chmodSync(file, 0o755);
  return dir;
}

function run(args: string[], pathPrefix: string) {
  return new Promise<{ status: number | null; stdout: string; stderr: string; ms: number }>((resolve, reject) => {
    const started = Date.now();
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: `${pathPrefix}:${process.env.PATH ?? ""}` },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr, ms: Date.now() - started }));
  });
}

describe("bounded npm invocations", () => {
  it("lets a command that answers finish, and passes its status through", async () => {
    const dir = fakeNpm('echo "1.15.3"');
    const result = await run(["--seconds", "5", "--", "npm", "view", "resuxjs", "version"], dir);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe("1.15.3");
  });

  it("kills a read that never answers, names it, and exits 124", async () => {
    const dir = fakeNpm("sleep 30");
    const result = await run(["--seconds", "1", "--", "npm", "view", "resuxjs", "dist-tags.latest"], dir);
    expect(result.status).toBe(124);
    expect(result.ms).toBeLessThan(15_000);
    expect(result.stderr).toContain("timed out after 1s");
    expect(result.stderr).toContain("a read that times out changed nothing");
  });

  it("does not repeat a timed-out write, and says the outcome is unknown", async () => {
    const dir = fakeNpm("sleep 30");
    const result = await run(["--seconds", "1", "--", "npm", "dist-tag", "add", "resuxjs@1.15.3", "latest"], dir);
    expect(result.status).toBe(124);
    expect(result.stderr).toContain("its outcome is unknown, so it is not repeated");
    expect(result.stderr).toContain("re-read the registry before doing anything else");
  });

  it("re-reads after a timed-out write and reports that it landed", async () => {
    // The tag write hangs, and the re-read that follows answers with the version: the write landed before npm hung.
    const dir = fakeNpm('case "$1" in view) echo "1.15.3";; *) sleep 30;; esac');
    const result = await run(
      [
        "--seconds", "1",
        "--verify-tag", "latest",
        "--verify-name", "resuxjs",
        "--verify-version", "1.15.3",
        "--", "npm", "dist-tag", "add", "resuxjs@1.15.3", "latest",
      ],
      dir,
    );
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("the timed-out write did land");
  });

  it("re-reads after a timed-out write and reports that it did not land", async () => {
    const dir = fakeNpm('case "$1" in view) echo "1.15.2";; *) sleep 30;; esac');
    const result = await run(
      [
        "--seconds", "1",
        "--verify-tag", "latest",
        "--verify-name", "resuxjs",
        "--verify-version", "1.15.3",
        "--", "npm", "dist-tag", "add", "resuxjs@1.15.3", "latest",
      ],
      dir,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("the timed-out write did not land");
    expect(result.stderr).toContain("a retry re-reads the registry");
  });
});
