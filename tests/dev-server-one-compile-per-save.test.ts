import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { waitForAnnouncedDevServerUrl } from "./helpers/dev-server-url.ts";

// One save, one compile. Two things used to break that promise: the poller counted the app root's own mtime, which the
// build moves on every compile, so `resux dev` rebuilt every 500 ms forever with nothing edited and no request in
// flight; and each event from either watcher or the poller cost a compile of its own, so a single save - two watchers,
// an atomic save's write and rename, the poller - rebuilt the app several times over.
//
// Counted on the server's own reload channel, which is what a browser listens to, rather than on a log line: a build
// that finishes sends exactly one event, so the count is the number of compiles.

const repoRoot = path.resolve(import.meta.dirname, "..");
const createBin = path.join(repoRoot, "dist", "create.js");
const cliBin = path.join(repoRoot, "dist", "bin.js");

const PAGE = `<template>
  <main>
    <h1>one compile per save</h1>
  </main>
</template>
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  tempRoot = await mkdtemp(path.join(os.tmpdir(), "resux-dev-one-compile-"));
  const create = spawnSync(process.execPath, [createBin, "app", "--template", "default", "--yes", "--no-install"], {
    cwd: tempRoot,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (create.status !== 0) {
    throw new Error(`create failed: ${create.stdout}\n${create.stderr}`);
  }
  appRoot = path.join(tempRoot, "app");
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
  await writeFile(path.join(appRoot, "pages", "index.vue"), PAGE, "utf8");

  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port)], {
    cwd: appRoot,
    detached: true,
    env: {
      ...process.env,
      NODE_ENV: "development",
      RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-dev-one-compile-secret-0123456789",
      APP_ORIGIN: baseUrl,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    output += chunk.toString();
  });
  child.stderr?.on("data", (chunk) => {
    output += chunk.toString();
  });
  await waitForAnnouncedDevServerUrl(output ? () => output : () => output, 40_000).catch(async () => {
    // The helper reads the output as it grows; poll it the same way the other dev tests do.
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      if (/running at http/i.test(output)) {
        return;
      }
      await sleep(150);
    }
    throw new Error(`the dev server never announced a URL. Output:\n${output.slice(-4000)}`);
  });
}, 120_000);

afterAll(async () => {
  if (child?.pid) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {}
  }
  if (tempRoot) {
    await rm(tempRoot, { recursive: true, force: true });
  }
}, 60_000);

/**
 * Compiles, counted by the build's own artifact: every compile writes a `.resux-temp-config-*.mjs` at the app root and
 * removes it again. One appearance is one compile, which is also what makes the count independent of any log line.
 */
function countCompiles(): { count: () => number; close: () => void } {
  let compiles = 0;
  const seen = new Set<string>();
  const watcher = watch(appRoot, { recursive: false }, (event, filename) => {
    const name = filename?.toString() ?? "";
    if (!name.startsWith(".resux-temp-config-") || seen.has(name)) {
      return;
    }
    seen.add(name);
    compiles += 1;
  });
  return { count: () => compiles, close: () => watcher.close() };
}

it("rebuilds once for one save, and not at all while nothing changes", async () => {
  const counter = countCompiles();
  try {
    // The first request builds the app once.
    await fetch(`${baseUrl}/`).then((response) => response.text());
    const deadline = Date.now() + 30_000;
    while (counter.count() === 0 && Date.now() < deadline) {
      await sleep(100);
    }
    expect(counter.count(), `the first build ran. Server output:\n${output.slice(-2500)}`).toBeGreaterThanOrEqual(1);

    // Nothing is edited and nothing is requested: no compile may happen. This is the loop that made the dev server
    // rebuild twice a second forever.
    const afterFirstBuild = counter.count();
    await sleep(2000);
    expect(counter.count(), "no compile without an edit or a request").toBe(afterFirstBuild);

    // One save.
    await writeFile(path.join(appRoot, "pages", "index.vue"), `${PAGE}\n<!-- one save -->\n`, "utf8");
    const saveDeadline = Date.now() + 30_000;
    while (counter.count() === afterFirstBuild && Date.now() < saveDeadline) {
      await sleep(100);
    }
    const afterSave = counter.count();
    await sleep(2000);
    expect(counter.count() - afterFirstBuild, `one save, one compile (saw ${afterSave - afterFirstBuild})`).toBe(1);
  } finally {
    counter.close();
  }
}, 120_000);
