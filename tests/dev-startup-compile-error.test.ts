import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitForAnnouncedDevServerUrlWithPortRetry } from "./helpers/dev-server-url.ts";

// `resux dev` on an app whose first build fails is the case the dev recovery exists for: before it, the process exited
// before listening, so the browser showed "connection refused" and the reason was only in a terminal nobody was
// watching. The recovery test next door starts from a good build and breaks the page afterwards, which exercises the
// watcher; nothing there reaches the startup path, so deleting the try/catch around the first build left every test
// green. This one starts the server already broken and asks it the same question.

const repoRoot = path.resolve(import.meta.dirname, "..");
const createBin = path.join(repoRoot, "dist", "create.js");
const cliBin = path.join(repoRoot, "dist", "bin.js");

const WORKING_PAGE = `<template>
  <main>
    <h1>startup recovery page is serving</h1>
  </main>
</template>
`;

const BROKEN_PAGE = `<template>
  <main>
    <h1>startup recovery page is serving</h1>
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

async function waitFor(check: () => Promise<boolean>, deadlineMs: number, what: string): Promise<void> {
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
  throw new Error(`Timed out after ${deadlineMs}ms waiting for ${what}. Child output:\n${output.slice(-4000)}${lastError ? `\nLast error: ${lastError}` : ""}`);
}

async function get(pathname: string): Promise<{ status: number; body: string }> {
  const response = await fetch(`${baseUrl}${pathname}`, { signal: AbortSignal.timeout(10_000) });
  return { status: response.status, body: await response.text() };
}

async function startAttempt(): Promise<{
  port: number;
  child: ReturnType<typeof spawn>;
  readOutput: () => string;
  stop: () => Promise<void>;
}> {
  const port = await freePort();
  output = "";
  const attemptChild = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port)], {
    cwd: appRoot,
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "development",
      RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-dev-startup-secret-0123456789abcdef",
      APP_ORIGIN: `http://127.0.0.1:${port}`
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
    stop: () => endAttempt(attemptChild)
  };
}

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-dev-startup-error-"));
  const create = spawnSync(process.execPath, [createBin, "app", "--template", "default", "--yes", "--no-install"], {
    cwd: tempRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024
  });
  if (create.status !== 0) {
    throw new Error(`create-resuxjs failed: ${create.stdout}\n${create.stderr}`);
  }
  appRoot = path.join(tempRoot, "app");
  // The app resolves this checkout's dependencies through links rather than a second install, the same way the
  // recovery test does it, so nothing is written into the repository's own node_modules.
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
  // Broken before the server starts: the first build is the one that fails.
  await writeFile(path.join(appRoot, "pages", "index.vue"), BROKEN_PAGE, "utf8");
  // An explicit --port is refused when something else took it between the probe above and the bind, so an attempt that
  // loses that race is started again on a fresh port instead of failing the file. APP_ORIGIN keeps the requested
  // origin: these tests assert markup, not absolute URLs, and the banner names the port that actually answered.
  const started = await waitForAnnouncedDevServerUrlWithPortRetry({ start: startAttempt, deadlineMs: 120_000 });
  baseUrl = started.url;
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 500 && page.body.includes("The build failed");
  }, 180_000, "the dev server to come up serving the startup compile error");
}, 300_000);

// Windows has no POSIX process groups: kill(-pid) throws there and the dev server keeps running, which leaves the
// scaffold busy and turns a passing run red on cleanup. taskkill ends the tree on Windows, and /F is what a test
// teardown wants anyway.
function endProcessTree(pid: number, force: boolean): void {
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore" });
    return;
  }
  try {
    process.kill(-pid, force ? "SIGKILL" : "SIGTERM");
  } catch {
    // The tree is already gone.
  }
}

async function waitForExit(target: ReturnType<typeof spawn>, deadlineMs: number): Promise<boolean> {
  if (target.exitCode !== null || target.signalCode !== null) {
    return true;
  }
  return new Promise<boolean>((resolve) => {
    target.once("exit", () => resolve(true));
    setTimeout(() => resolve(false), deadlineMs);
  });
}

/** Ends one dev server attempt, and refuses to leave it running: a survivor holds the scaffold's directories open. */
async function endAttempt(attemptChild: ReturnType<typeof spawn>): Promise<void> {
  const pid = attemptChild.pid;
  if (!pid) {
    return;
  }
  endProcessTree(pid, false);
  if (await waitForExit(attemptChild, 15_000)) {
    return;
  }
  endProcessTree(pid, true);
  if (!(await waitForExit(attemptChild, 15_000))) {
    throw new Error(`the dev server (pid ${pid}) survived teardown, so its scaffold cannot be removed cleanly`);
  }
}

afterAll(async () => {
  if (child) {
    await endAttempt(child);
  }
  if (tempRoot) {
    // Windows keeps the scaffold's directories busy for a moment after the child dies, and a bare rm fails the whole
    // suite with EBUSY on a test that passed. Retry instead of turning a passing run red.
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 60_000);

it("serves the startup compile error instead of exiting, and recovers once the file is fixed", async () => {
  const broken = await get("/");
  expect(broken.status).toBe(500);
  expect(broken.body).toContain("The build failed");
  expect(broken.body).toMatch(/pages[\\/]index\.vue/);
  // The process has to still be running: a server that died after answering is the failure this guards.
  expect(child?.exitCode).toBeNull();

  await writeFile(path.join(appRoot, "pages", "index.vue"), WORKING_PAGE, "utf8");
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 200 && page.body.includes("startup recovery page is serving");
  }, 180_000, "the page to serve after the startup error is fixed");

  expect(child?.exitCode).toBeNull();
}, 300_000);
