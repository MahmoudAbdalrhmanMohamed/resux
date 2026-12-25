import { mkdtemp, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCreateResux } from "../src/create.js";

// Ctrl+D at any prompt used to end the wizard with "AbortError: Aborted with Ctrl+D" and a full Node stack trace:
// readline rejects the pending question, nothing caught it, and the entry points await the promise at top level. A
// stranger who changed their mind met a crash.
//
// These tests drive the real readline interface over process.stdin with the TTY flags set, which is what a terminal
// is, and push EOT (0x04) where the user would press Ctrl+D. The prompt each case expects to abort at is asserted, so
// a case that drifts to an earlier prompt does not quietly pass.

const stdinIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
const stdoutIsTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const originalWrite = process.stdout.write;

interface DriveResult {
  outcome: "resolved" | "rejected";
  error: string;
  written: string;
  logs: string[];
  exitCode: number | undefined;
  createdFiles: string[];
}

function defineTTY(target: NodeJS.WriteStream | NodeJS.ReadStream, value: boolean): void {
  Object.defineProperty(target, "isTTY", { value, configurable: true, writable: true });
}

/** Waits until the wizard has written `needle`, or gives up: the wait is the prompt, not a delay. */
async function waitForOutput(written: string[], needle: string, timeoutMs = 20_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (written.join("").includes(needle)) return true;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return false;
}

async function driveToCtrlD(answers: string[], targetPrompt: string): Promise<DriveResult> {
  defineTTY(process.stdin, true);
  defineTTY(process.stdout, true);

  const dir = await mkdtemp(path.join(os.tmpdir(), "resux-abort-"));
  const cwd = process.cwd();
  process.chdir(dir);

  const written: string[] = [];
  const logs: string[] = [];
  const originalLog = console.log;
  (process.stdout as unknown as { write: (chunk: unknown) => boolean }).write = (chunk: unknown) => {
    written.push(String(chunk));
    return true;
  };
  console.log = (...values: unknown[]) => {
    logs.push(values.map((value) => String(value)).join(" "));
  };

  let timer: ReturnType<typeof setInterval> | undefined;
  try {
    const run = runCreateResux(["aborted-app"]);
    // The answers keep their cadence - they only advance the wizard - and the abort is anchored to the prompt this case
    // names rather than to the timer: on a slow runner the timer raced the wizard and the Ctrl+D landed a prompt early,
    // which is how this failed on windows-latest while passing everywhere else.
    let index = 0;
    timer = setInterval(() => {
      if (index < answers.length) {
        process.stdin.push(answers[index++]);
      }
    }, 60);
    // The wait is asserted, not advisory: a wizard that drifts away from the prompt fails here, with the output, instead
    // of sending the abort anyway and passing because the prompt showed up in the capture afterwards.
    expect(await waitForOutput(written, targetPrompt)).toBe(true);
    process.stdin.push("\x04");
    let outcome: "resolved" | "rejected" = "resolved";
    let error = "";
    try {
      await run;
    } catch (thrown) {
      outcome = "rejected";
      error = String(thrown);
    }
    return {
      outcome,
      error,
      written: written.join(""),
      logs,
      exitCode: process.exitCode,
      createdFiles: await readdir(dir),
    };
  } finally {
    // Cleared here, not on the happy path: anything that throws between starting the timer and clearing it would leave
    // an interval pushing answers into a restored stdin.
    if (timer) clearInterval(timer);
    console.log = originalLog;
    (process.stdout as unknown as { write: unknown }).write = originalWrite;
    process.chdir(cwd);
    process.exitCode = 0;
    await rm(dir, { recursive: true, force: true });
  }
}

afterEach(() => {
  if (stdinIsTTY) {
    Object.defineProperty(process.stdin, "isTTY", stdinIsTTY);
  } else {
    delete (process.stdin as unknown as Record<string, unknown>).isTTY;
  }
  if (stdoutIsTTY) {
    Object.defineProperty(process.stdout, "isTTY", stdoutIsTTY);
  } else {
    delete (process.stdout as unknown as Record<string, unknown>).isTTY;
  }
  process.exitCode = 0;
});

const cases: Array<{ name: string; answers: string[]; prompt: string }> = [
  { name: "the template prompt", answers: [], prompt: "Template (minimal, default" },
  { name: "the first feature prompt", answers: ["\n"], prompt: "Enable Tailwind CSS setup?" },
  { name: "a later feature prompt", answers: ["\n", "\n", "\n"], prompt: "Enable PWA manifest scaffold?" },
  { name: "the install prompt", answers: Array.from({ length: 10 }, () => "\n"), prompt: "Install dependencies?" },
];

describe("Ctrl+D at a prompt", () => {
  for (const entry of cases) {
    it(`cancels cleanly at ${entry.name}`, async () => {
      const result = await driveToCtrlD(entry.answers, entry.prompt);

      // The prompt the case is about really was on screen when the abort happened: the driver waits for it, and this
      // asserts the wait did not time out on a wizard that had drifted somewhere else.
      expect(result.written).toContain(entry.prompt);
      // Nothing threw, and nothing was created: every prompt runs before the target directory is touched.
      expect(result.error).toBe("");
      expect(result.outcome).toBe("resolved");
      expect(result.createdFiles).toEqual([]);
      // One line, on the terminal the wizard was using, and an exit code that says it did not create anything.
      expect(result.logs.join("\n")).toContain("Cancelled.");
      expect(result.exitCode).toBe(1);
      // No stack trace, and no error name, on either stream.
      expect(result.logs.join("\n")).not.toContain("AbortError");
      expect(result.logs.filter((line) => /^\s+at /.test(line))).toEqual([]);
      expect(result.written).not.toContain("AbortError");
    }, 30000);
  }
});
