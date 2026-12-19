// The bound on an npm invocation, and what a timed-out write means.
//
// The publish job's budget has to cover every wait it runs, and an npm command is a wait: `npm view` with fetch flags
// still took 50 seconds against a registry that accepted the connection and never answered. Every registry npm call in
// the workflow goes through scripts/npm-bounded.mjs, so this covers the bound itself and the two answers it can give
// after a write times out - it landed, or it did not - using a stand-in npm rather than the real one.

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// This file writes a shell script fixture with a shebang and chmods it, which only means anything on a POSIX host:
// Windows cannot execute a shebang script and does not model mode bits. The bound itself is platform-independent, so
// these cases are skipped there by process.platform rather than left to pass for the wrong reason.
const posixOnly = process.platform !== "win32";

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

describe.skipIf(!posixOnly)("bounded npm invocations", () => {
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

  it("calls an unreadable re-read unknown, not a write that did not land", async () => {
    // The write hangs and the re-read answers nothing: that is not evidence the write failed.
    const dir = fakeNpm('case "$1" in view) exit 1;; *) sleep 30;; esac');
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
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("outcome is unknown, not a failure");
  });

  it("kills a child that ignores SIGTERM, and waits until the group is gone", async () => {
    // The direct child traps SIGTERM and exits; its own child traps SIGTERM too and keeps running. The bound has to
    // reach the group, not just the direct child, or the step is left holding a live process.
    const dir = fakeNpm(
      [
        "trap '' TERM",
        "sh -c 'trap \"\" TERM; echo $$ > /tmp/npm-bounded-resist.pid; sleep 60' &",
        "sleep 60",
      ].join("\n"),
    );
    const result = await run(["--seconds", "1", "--", "npm", "view", "resuxjs", "version"], dir);
    expect(result.status).toBe(124);
    // The resistant grandchild is gone: its pid no longer answers.
    let pid = 0;
    try {
      pid = Number(readFileSync("/tmp/npm-bounded-resist.pid", "utf8").trim());
    } catch {
      pid = 0;
    }
    if (pid > 0) {
      // A zombie is not a live process: the point is that nothing is still running, not that the slot is freed.
      let state = "gone";
      try {
        const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
        const close = stat.lastIndexOf(")");
        state = stat.slice(close + 2).split(" ")[0] ?? "unknown";
      } catch {
        state = "gone";
      }
      expect(state === "gone" || state === "Z").toBe(true);
    }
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
