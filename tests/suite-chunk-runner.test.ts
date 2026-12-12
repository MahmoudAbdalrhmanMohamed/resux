import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// scripts/run-suite-chunks.mjs runs the suite in chunks and records the result in one file. The dangerous failure is
// not a red run, it is a results file left over from an earlier run: it reads exactly like a pass for a tree that was
// never tested. These tests drive the script against a fake vitest so the guard can be observed directly.
//
// A run is never allowed to inherit a results file, so the second run in these tests starts with one sitting there on
// purpose, and the test reads what happened to it.

const run = promisify(execFile);
const script = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts", "run-suite-chunks.mjs");

interface Fixture {
  repo: string;
  env: NodeJS.ProcessEnv;
  results: string;
}

function makeFixture(options: { files?: string[]; expected?: number; failOn?: string } = {}): Fixture {
  const root = mkdtempSync(path.join(os.tmpdir(), "rx-suite-chunks-"));
  const repo = path.join(root, "repo");
  const bin = path.join(root, "bin");
  mkdirSync(bin, { recursive: true });
  for (const file of options.files ?? ["a.test.ts", "b.test.ts", "nested/c.test.ts"]) {
    const full = path.join(repo, "tests", file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, "// placeholder\n");
  }
  // A fake vitest: it prints the per-file lines the script tallies, and can be told to fail. It is a JavaScript entry
  // point run through node rather than a `#!/bin/sh` script named `npx`, because Windows cannot spawn either a shell
  // script or a bare `npx` without a shell, and the run then records "exit=null" for every chunk instead of a result.
  const fakeVitest = path.join(bin, "fake-vitest.mjs");
  writeFileSync(
    fakeVitest,
    `const files = process.argv.slice(2).filter((arg) => arg.startsWith("tests/") && arg.endsWith(".test.ts"));
let failed = false;
for (const file of files) {
  if (process.env.FAKE_FAIL_FILE && file === process.env.FAKE_FAIL_FILE) {
    process.stderr.write(\`FAIL \${file}\\n\`);
    failed = true;
    continue;
  }
  process.stdout.write(\` \\u001b[32m\\u2713\\u001b[0m \${file} (3 tests) 1ms\\n\`);
}
process.exit(failed ? 1 : 0);
`,
  );
  const results = path.join(repo, ".suite-chunks", "results.txt");
  mkdirSync(path.dirname(results), { recursive: true });
  const expectedFile = path.join(repo, ".suite-chunks", "expected-tests.txt");
  if (options.expected !== undefined) {
    writeFileSync(expectedFile, `${options.expected}\n`);
  }
  return {
    repo,
    results,
    env: {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
      RX_VITEST: fakeVitest,
      RX_REPO: repo,
      RX_TESTS: "tests",
      RX_CHUNKS: "2",
      RX_RESULT: ".suite-chunks/results.txt",
      RX_LOG_DIR: ".suite-chunks",
      RX_EXPECTED: options.expected !== undefined ? ".suite-chunks/expected-tests.txt" : "absent",
      FAKE_FAIL_FILE: options.failOn ?? "",
    },
  };
}

async function runScript(env: NodeJS.ProcessEnv): Promise<{ code: number; stdout: string }> {
  try {
    const { stdout } = await run(process.execPath, [script], { env, encoding: "utf8" });
    return { code: 0, stdout };
  } catch (error) {
    const failure = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failure.code ?? 1, stdout: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
  }
}

function runIdOf(results: string): string {
  const first = readFileSync(results, "utf8").split("\n")[0] ?? "";
  const match = /^run (\S+):/.exec(first);
  if (!match) {
    throw new Error(`the results file does not start with a run id: ${JSON.stringify(first)}`);
  }
  return match[1]!;
}

describe("the chunked suite runner", () => {
  it("records a run and stamps every line with its id", async () => {
    const fixture = makeFixture({ expected: 9 });
    const result = await runScript(fixture.env);
    expect(result.code).toBe(0);
    const text = readFileSync(fixture.results, "utf8").trim().split("\n");
    const runId = runIdOf(fixture.results);
    expect(text.every((line) => line.startsWith(`run ${runId}: `))).toBe(true);
    expect(text[text.length - 1]).toBe(`run ${runId}: done`);
    expect(result.stdout).toContain("coverage ok: 3 test files");
    expect(result.stdout).toContain("tests counted: 9");
  }, 20000);

  it("moves a previous results file aside instead of inheriting it", async () => {
    const fixture = makeFixture({ expected: 9 });
    writeFileSync(fixture.results, "run 20000101T000000-1: chunk1 exit=0 files=3\nrun 20000101T000000-1: done\n");

    const result = await runScript(fixture.env);
    expect(result.code).toBe(0);

    const current = readFileSync(fixture.results, "utf8");
    expect(current).not.toContain("20000101T000000-1");
    const moved = readdirSync(path.dirname(fixture.results)).filter((name) => name.includes(".stale-"));
    expect(moved).toHaveLength(1);
    expect(readFileSync(path.join(path.dirname(fixture.results), moved[0]!), "utf8")).toContain("20000101T000000-1");
    expect(result.stdout).toContain("moved the previous results file aside");
  }, 20000);

  it("fails a run whose total is below the recorded one", async () => {
    const fixture = makeFixture({ expected: 12 });
    const result = await runScript(fixture.env);
    expect(result.code).toBe(1);
    expect(readFileSync(fixture.results, "utf8")).toContain("SHORT RUN: counted 9, expected at least 12");
  }, 20000);

  it("says a chunk could not run, rather than recording an exit status it never had", async () => {
    const fixture = makeFixture();
    const result = await runScript({ ...fixture.env, RX_VITEST: path.join(fixture.repo, "no-such-vitest") });

    expect(result.code).toBe(1);
    const text = readFileSync(fixture.results, "utf8");
    expect(text).toMatch(/chunk\d could not run: .*files=\d/);
    expect(text).not.toMatch(/exit=null/);
  }, 20000);

  it("fails the run when a chunk exits non-zero", async () => {
    // No recorded total here, so the short-run check cannot fire first and the chunk failure is what is read.
    const fixture = makeFixture({ failOn: "tests/b.test.ts" });
    const result = await runScript(fixture.env);
    expect(result.code).toBe(1);
    const text = readFileSync(fixture.results, "utf8");
    expect(text).toMatch(/chunk\d exit=1 files=\d/);
    expect(text).toContain("chunk(s) exited non-zero");
  }, 20000);
});
