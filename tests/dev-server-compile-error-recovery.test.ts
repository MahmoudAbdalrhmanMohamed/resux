import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitForAnnouncedDevServerUrlWithPortRetry } from "./helpers/dev-server-url.ts";

// The dev server has to survive a compile error and come back when the file is fixed. That is a promise about a
// running process, not about a function: the only honest test spawns the CLI the way a person does, breaks a page,
// asks the browser's question, fixes the file, asks again, and breaks it a second time to prove recovery is not a
// one-way door. Everything here waits on a deadline and reads the child's own output when it fails, so a red run
// says what the process was doing instead of just "timed out".

const repoRoot = path.resolve(import.meta.dirname, "..");
const createBin = path.join(repoRoot, "dist", "create.js");
const cliBin = path.join(repoRoot, "dist", "bin.js");

const WORKING_PAGE = `<template>
  <main>
    <h1>recovery page is serving</h1>
  </main>
</template>
`;

const BROKEN_PAGE = `<template>
  <main>
    <h1>recovery page is serving</h1>
  </main>
</template>

<script setup lang="ts">
const broken = ;
</script>
`;

let tempRoot = "";
let appRoot = "";
let child: ReturnType<typeof spawn> | undefined;
let output = "";
let baseUrl = "";

// What the last request actually did, recorded so a deadline failure names the URL it waited on, what came back and
// whether anything was listening at all. A bare "timed out" costs a whole run to diagnose; these four fields are what
// turned the Windows failure into a question with an answer.
const attempts = { count: 0, url: "", status: 0, body: "", error: "" };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function waitFor(
  check: () => Promise<boolean>,
  deadlineMs: number,
  what: string,
  diagnose?: () => Promise<string>,
): Promise<void> {
  const start = Date.now();
  let lastError = "";
  while (Date.now() - start < deadlineMs) {
    try {
      if (await check()) {
        return;
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const extra = diagnose ? `\n${await diagnose()}` : "";
  throw new Error(`Timed out after ${deadlineMs}ms waiting for ${what}.${extra}\nChild output:\n${output.slice(-4000)}${lastError ? `\nLast error: ${lastError}` : ""}`);
}

async function get(pathname: string): Promise<{ status: number; body: string }> {
  const url = `${baseUrl}${pathname}`;
  attempts.count += 1;
  attempts.url = url;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    const body = await response.text();
    attempts.status = response.status;
    attempts.body = body;
    attempts.error = "";
    return { status: response.status, body };
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    attempts.error = `${error instanceof Error ? error.message : String(error)}${cause?.code ? ` (${cause.code})` : ""}${cause?.message && !cause.code ? ` (${cause.message})` : ""}`;
    throw error;
  }
}

/** Whether anything answers a TCP connection at the URL's host and port, and what the failure was if not. */
function probeTcp(url: string): Promise<string> {
  return new Promise((resolve) => {
    const { hostname, port } = new URL(url);
    const socket = net.connect({ host: hostname, port: Number(port) });
    const done = (result: string) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(5_000, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error: NodeJS.ErrnoException) => done(error.code ?? error.message));
  });
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

beforeAll(async () => {
  // The app is scaffolded by the repo's own creator, so it has the package.json and scripts a person's app has.
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-dev-recovery-"));
  const create = spawnSync(process.execPath, [createBin, "app", "--template", "default", "--yes", "--no-install"], {
    cwd: tempRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  if (create.status !== 0) {
    throw new Error(`create-resuxjs failed: ${create.stdout}\n${create.stderr}`);
  }
  appRoot = path.join(tempRoot, "app");
  // The app runs against this checkout's dependencies instead of a second install: installing the template's whole
  // dependency tree inside a test costs a minute and, on a small machine, gets killed for memory before it finishes.
  // Every entry is linked into the app's own node_modules, with resuxjs pointing at this checkout. Nothing is written
  // into the repository's node_modules: a link created there outlives the test and changes what every later step of
  // the job resolves, which is how this test first broke the deploy-artifact tests.
  const repoModules = path.join(repoRoot, "node_modules");
  const appModules = path.join(appRoot, "node_modules");
  await mkdir(appModules, { recursive: true });
  for (const entry of await readdir(repoModules)) {
    if (entry === "resuxjs") {
      continue;
    }
    await symlink(path.join(repoModules, entry), path.join(appModules, entry), "junction");
  }
  await symlink(repoRoot, path.join(appModules, "resuxjs"), "junction");
  await writeFile(path.join(appRoot, "pages", "index.vue"), WORKING_PAGE, "utf8");
  // An explicit --port is refused when something else took it between the probe and the bind, so an attempt that loses
  // that race starts again on a fresh port rather than failing the file. APP_ORIGIN keeps the requested origin: these
  // tests assert markup, not absolute URLs, and the banner names the port that answered.
  const started = await waitForAnnouncedDevServerUrlWithPortRetry({
    start: async () => {
      const port = await freePort();
      const requestedUrl = `http://127.0.0.1:${port}`;
      output = "";
      const attemptChild = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port)], {
        cwd: appRoot,
        detached: true,
        env: {
          ...process.env,
          NODE_ENV: "development",
          RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-dev-recovery-secret-0123456789abcdef",
          APP_ORIGIN: requestedUrl
        },
        stdio: ["ignore", "pipe", "pipe"]
      });
      attemptChild.stdout?.on("data", (chunk) => {
        output += String(chunk);
      });
      attemptChild.stderr?.on("data", (chunk) => {
        output += String(chunk);
      });
      child = attemptChild;
      return {
        port,
        child: attemptChild,
        readOutput: () => output,
        stop: () => stopChild(attemptChild)
      };
    }
  });
  baseUrl = started.url;
  const describeStall = async () => [
    `url waited on: ${attempts.url || "(none yet)"}`,
    `requests attempted: ${attempts.count}`,
    `tcp probe: ${await probeTcp(baseUrl)}`,
    `last status: ${attempts.status || "(no response)"}`,
    `last fetch error: ${attempts.error || "(none)"}`,
    `last body: ${attempts.body ? JSON.stringify(attempts.body.slice(0, 160)) : "(empty)"}`,
    `child alive: ${child?.exitCode === null && child?.signalCode === null ? "yes" : `no (exit ${child?.exitCode ?? child?.signalCode})`}`,
    // The child's own last words. The dev server prints a start and a completion line for its first compile and a
    // completion line for every rebuild, so a stall behind a rebuild shows the last compile it finished and then
    // silence: the missing completion line is the signal, and the startup lines are no longer all this capture holds.
    `child output, last 40 lines:\n${output.split("\n").slice(-40).join("\n")}`,
  ].join("\n");
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 200 && page.body.includes("recovery page is serving");
  }, 180_000, "the dev server to serve the working page", describeStall);
}, 300_000);

/** Ends one dev server attempt, whichever one it is: a retried attempt must not keep the scaffold or the port. */
async function stopChild(target: ReturnType<typeof spawn>): Promise<boolean> {
  if (!target.pid) {
    return true;
  }
  const closed = new Promise<boolean>((resolve) => {
    if (target.exitCode !== null || target.signalCode !== null) {
      resolve(true);
      return;
    }
    target.once("exit", () => resolve(true));
    setTimeout(() => resolve(false), 10_000);
  });
  try {
    process.kill(-target.pid, "SIGKILL");
  } catch {
    target.kill("SIGKILL");
  }
  return closed;
}

afterAll(async () => {
  // The tree has to be gone when the test ends: a dev server left behind holds the port and the next run fails for
  // a reason that has nothing to do with what it was testing.
  let exited = true;
  if (child?.pid) {
    exited = await stopChild(child);
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
  }
  expect(exited).toBe(true);
}, 60_000);

it("serves the compile error, recovers when the file is fixed, and breaks again", async () => {
  await writeFile(path.join(appRoot, "pages", "index.vue"), BROKEN_PAGE, "utf8");

  let brokenBody = "";
  await waitFor(async () => {
    const page = await get("/");
    if (page.status !== 500) {
      return false;
    }
    brokenBody = page.body;
    return page.body.includes("The build failed");
  }, 120_000, "the compile error page after breaking the page");

  // The message is the whole point of the page: once, not once per request and not once per route.
  expect(countOccurrences(brokenBody, "The build failed")).toBe(1);
  expect(brokenBody).toMatch(/pages[\\/]index\.vue/);

  await writeFile(path.join(appRoot, "pages", "index.vue"), WORKING_PAGE, "utf8");
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 200 && page.body.includes("recovery page is serving");
  }, 180_000, "the page to serve again after the fix");

  // Recovery must not be a one-way door: breaking the same file again has to bring the error page back.
  await writeFile(path.join(appRoot, "pages", "index.vue"), BROKEN_PAGE, "utf8");
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 500 && page.body.includes("The build failed");
  }, 120_000, "the compile error page after breaking the page a second time");

  expect(child?.exitCode).toBeNull();
}, 420_000);
