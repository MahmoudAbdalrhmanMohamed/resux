import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitForQuiet } from "./helpers/dev-server-quiet.ts";
import { waitForAnnouncedDevServerUrlWithPortRetry } from "./helpers/dev-server-url.ts";

// A build directory of the app's own, so the generated .resux tree is not the output directory: the layout where the
// walk and the watchers have the most room to disagree about what counts as a source file. One request, no edits, one
// compile, and it stays one while the server sits quiet.

const repoRoot = path.resolve(import.meta.dirname, "..");
const createBin = path.join(repoRoot, "dist", "create.js");
const cliBin = path.join(repoRoot, "dist", "bin.js");

const PAGE = `<template>
  <main>
    <h1>custom build directory</h1>
  </main>
</template>
`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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

let tempRoot = "";
let child: ReturnType<typeof spawn> | undefined;
let output = "";

const compileCount = () => (output.match(/\[resux\] compiled in /g) ?? []).length;
const idleCount = () => (output.match(/\[resux\] dev idle/g) ?? []).length;

const waitFor = async (condition: () => boolean, label: string) => {
  const deadline = Date.now() + 60_000;
  while (!condition() && Date.now() < deadline) {
    await sleep(100);
  }
  expect(condition(), `${label}. Server output:\n${output.slice(-2500)}`).toBe(true);
};

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-dev-custom-builddir-"));
  const create = spawnSync(process.execPath, [createBin, "app", "--template", "default", "--yes", "--no-install"], {
    cwd: tempRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (create.status !== 0) {
    throw new Error(`create failed: ${create.stdout}\n${create.stderr}`);
  }
  const appRoot = path.join(tempRoot, "app");
  const appModules = path.join(appRoot, "node_modules");
  await mkdir(appModules, { recursive: true });
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry === "resuxjs") {
      continue;
    }
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(appModules, entry), "junction");
  }
  await symlink(repoRoot, path.join(appModules, "resuxjs"), "junction");
  await writeFile(path.join(appRoot, "pages", "index.vue"), PAGE, "utf8");
  // The output directory is the app's own, so the generated .resux tree is not it. Every build still writes .resux.
  await writeFile(path.join(appRoot, "resux.config.ts"), 'export default { buildDir: "custom-out" };\n', "utf8");

  const started = await waitForAnnouncedDevServerUrlWithPortRetry({
    deadlineMs: 60_000,
    start: async () => {
      const port = await freePort();
      // APP_ORIGIN follows the port this attempt actually asked for: these tests assert markup, not absolute URLs.
      const attemptUrl = `http://127.0.0.1:${port}`;
      output = "";
      const attemptChild = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port), "--host", "127.0.0.1"], {
          cwd: appRoot,
          detached: true,
          env: {
            ...process.env,
            NODE_ENV: "development",
            RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-dev-custom-builddir-secret-0123456789",
            APP_ORIGIN: attemptUrl,
            RESUX_DEV_IDLE_LOG: "1",
            // Why it rebuilt, with the watcher and the path, so a red on a runner nobody can log into says it in the failure.
            RESUX_DEV_DIRTY_LOG: "1",
          },
        stdio: ["ignore", "pipe", "pipe"],
      });
      attemptChild.stdout?.on("data", (chunk) => {
        output += chunk.toString();
      });
      attemptChild.stderr?.on("data", (chunk) => {
        output += chunk.toString();
      });
      child = attemptChild;
      return {
        port,
        child: attemptChild,
        readOutput: () => output,
        stop: () => stopChild(attemptChild),
      };
    },
  });
  const baseUrl = started.url;
  await waitFor(() => compileCount() >= 1, "the startup compile ran");
  (globalThis as { devBaseUrl?: string }).devBaseUrl = baseUrl;
}, 180_000);

/** Ends one dev server attempt, whichever one it is: a retried attempt must not keep the scaffold open. */
async function stopChild(target: ReturnType<typeof spawn>): Promise<void> {
  const exited = new Promise<void>((resolve) => {
    target.once("exit", () => resolve());
  });
  try {
    if (process.platform === "win32") {
      target.kill();
    } else if (target.pid) {
      process.kill(-target.pid, "SIGTERM");
    }
  } catch {}
  await Promise.race([exited, sleep(10_000)]);
}

afterAll(async () => {
  if (child) {
    await stopChild(child);
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 60_000);

it("compiles once for one request when the app has a build directory of its own", async () => {
  const baseUrl = (globalThis as { devBaseUrl?: string }).devBaseUrl!;
  const response = await fetch(`${baseUrl}/`).then((result) => result.text());
  expect(response).toContain("custom build directory");
  await waitFor(() => idleCount() >= 1, "the server reports the startup build has drained");
  expect(compileCount(), `one request, one compile. Server output:\n${output.slice(-2500)}`).toBe(1);
  // The window that proves nothing else compiled. It watches the drained-build line and the compile count together:
  // a compile that prints no drained line would be invisible to the first one alone. Same 2,000 ms as the sleep it
  // replaces, counted from the last change rather than from the call, and it fails if the server never settles.
  await waitForQuiet({
    signals: [{ name: "drains", count: idleCount }, { name: "compiles", count: compileCount }],
    readOutput: () => output,
    quietMs: 2000,
    label: "no compile without an edit or a request",
  });
  expect(compileCount(), `no compile without an edit or a request. Server output:\n${output.slice(-2500)}`).toBe(1);
}, 120_000);
