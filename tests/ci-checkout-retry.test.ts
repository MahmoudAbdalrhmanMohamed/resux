import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

// Two otherwise-clean heads went red on 18 Dec 2026 before any check ran: the checkout step failed with "Failed to
// connect to github.com port 443 after 5 ms" and git exit 128. The token cannot re-run a job, so each red cost a fresh
// commit to clear.
//
// The workflow now runs actions/checkout and, only when that failed, scripts/ci-checkout-retry.mjs - so this file tests
// the thing that would otherwise be untested YAML: that the fallback retries with backoff, that it stops after a bounded
// number of attempts, and that it exits non-zero with the git output when every attempt fails. The git binary is stubbed
// on PATH, so the script's own control flow is what is measured and no network is involved.

// The stub is a file starting with a shebang and made executable with chmod, handed to the script with --git. That is
// not a shape Windows can execute - a shebang script has no exit status there - so this file runs where the shape works
// and says so, rather than passing on Windows for the ordinary reason and claiming coverage it does not have.
const windows = process.platform === "win32";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

interface Stub {
  /** How many `git fetch` calls fail before one succeeds; Infinity means every one fails. */
  failures: number;
}

/** A `git` that fails `fetch` a fixed number of times, records every call, and succeeds on `checkout`. */
async function makeStub({ failures }: Stub): Promise<{ dir: string; log: string; count: string }> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-checkout-stub-"));
  roots.push(dir);
  const log = path.join(dir, "calls.log");
  const count = path.join(dir, "fetch-count");
  await writeFile(count, "0");
  const script = [
    "#!/usr/bin/env node",
    'const fs = require("node:fs");',
    "const args = process.argv.slice(2).join(\" \");",
    `fs.appendFileSync(${JSON.stringify(log)}, args + "\\n");`,
    'if (args.startsWith("fetch")) {',
    `  const countPath = ${JSON.stringify(count)};`,
    '  const seen = Number(fs.readFileSync(countPath, "utf8"));',
    "  fs.writeFileSync(countPath, String(seen + 1));",
    `  if (seen < ${Number.isFinite(failures) ? failures : 1e9}) {`,
    '    process.stderr.write("fatal: unable to access \'https://github.com/owner/repo.git/\': Failed to connect to github.com port 443 after 5 ms: Couldn\'t connect to server\\n");',
    "    process.exit(128);",
    "  }",
    "}",
    "process.exit(0);",
    "",
  ].join("\n");
  await writeFile(path.join(dir, "git"), script);
  await chmod(path.join(dir, "git"), 0o755);
  return { dir, log, count };
}

function runScript(stub: Stub, workdir: string, extra: string[] = []): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return stub.then(async ({ dir }) => {
    const script = path.resolve("scripts", "ci-checkout-retry.mjs");
    // The stub is named outright rather than put on PATH: the script resolves git from a fixed list of runner paths and
    // takes --git for anything else, so nothing here depends on what the environment's PATH happens to contain.
    const child = spawn(
      process.execPath,
      [script, "--path", workdir, "--git", path.join(dir, "git"), "--attempts", "3", "--base-delay-ms", "1", ...extra],
      {
        env: {
          ...process.env,
          GITHUB_REPOSITORY: "owner/repo",
          GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
        },
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
  });
}

async function emptyWorkdir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-checkout-work-"));
  roots.push(dir);
  return dir;
}

describe.skipIf(windows)("the checkout fallback", () => {
  it("retries after a failed fetch and succeeds on the next attempt", async () => {
    const stub = makeStub({ failures: 1 });
    const workdir = await emptyWorkdir();
    const { code, stdout, stderr } = await runScript(stub, workdir);
    expect(code, stderr).toBe(0);
    expect(Number(await readFile((await stub).count, "utf8")), "the fetch was attempted twice").toBe(2);
    expect(stdout).toContain("fetched 0123456789abcdef0123456789abcdef01234567 on attempt 2 of 3");
    expect(stderr, "the first attempt's failure is reported rather than swallowed").toContain("port 443");
  });

  it("fails loudly when every attempt fails, and stops at the bound", async () => {
    const stub = makeStub({ failures: Number.POSITIVE_INFINITY });
    const workdir = await emptyWorkdir();
    const { code, stderr } = await runScript(stub, workdir);
    expect(code, "a repository that cannot be reached must fail the step").not.toBe(0);
    expect(Number(await readFile((await stub).count, "utf8")), "three attempts and no more").toBe(3);
    expect(stderr).toContain("3 attempts to fetch");
    expect(stderr, "the last git output is carried out, not summarised away").toContain("port 443");
  });

  it("does nothing when the workspace already carries a clone", async () => {
    const stub = makeStub({ failures: Number.POSITIVE_INFINITY });
    const workdir = await emptyWorkdir();
    await mkdir(path.join(workdir, ".git"), { recursive: true });
    const { code, stdout } = await runScript(stub, workdir);
    expect(code).toBe(0);
    expect(stdout).toContain("nothing to do");
    expect(Number(await readFile((await stub).count, "utf8")), "no git command ran on the happy path").toBe(0);
  });

  it("refuses to guess a commit when the environment carries none", async () => {
    const stub = makeStub({ failures: 0 });
    const workdir = await emptyWorkdir();
    const { dir } = await stub;
    const script = path.resolve("scripts", "ci-checkout-retry.mjs");
    const child = spawn(process.execPath, [script, "--path", workdir, "--git", path.join(dir, "git")], {
      env: { ...process.env, GITHUB_REPOSITORY: "owner/repo", GITHUB_SHA: "" },
    });
    const code = await new Promise((resolve) => child.on("close", resolve));
    expect(code).not.toBe(0);
  });
});
