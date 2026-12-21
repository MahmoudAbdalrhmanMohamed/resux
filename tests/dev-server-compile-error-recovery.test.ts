import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitForAnnouncedDevServerUrl } from "./helpers/dev-server-url.ts";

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
  const port = await freePort();
  const requestedUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port)], {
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
  child.stdout?.on("data", (chunk) => {
    output += String(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    output += String(chunk);
  });
  // The server walks forward from the port it was given when that port is taken between the probe above and the bind,
  // so the port in the banner is the only one this test can trust. APP_ORIGIN keeps the requested origin: these tests
  // assert markup, not absolute URLs.
  baseUrl = await waitForAnnouncedDevServerUrl({ readOutput: () => output, child });
  await waitFor(async () => {
    const page = await get("/");
    return page.status === 200 && page.body.includes("recovery page is serving");
  }, 180_000, "the dev server to serve the working page");
}, 300_000);

afterAll(async () => {
  // The tree has to be gone when the test ends: a dev server left behind holds the port and the next run fails for
  // a reason that has nothing to do with what it was testing.
  let exited = true;
  if (child?.pid) {
    const closed = new Promise<boolean>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve(true);
        return;
      }
      child.once("exit", () => resolve(true));
      setTimeout(() => resolve(false), 10_000);
    });
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      child.kill("SIGKILL");
    }
    exited = await closed;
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
