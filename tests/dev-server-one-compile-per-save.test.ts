import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from "node:fs/promises";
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
  // --host 127.0.0.1 so the announced address is the one a request can be sent to: without it the child binds every
  // interface and announces [::], and a test that dials the port it asked for is talking to a socket it never held.
  child = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port), "--host", "127.0.0.1"], {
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
  // The announcement is the only address worth trusting: the child walks forward from the port it was given when that
  // port is taken, and then announces the one it bound.
  baseUrl = await waitForAnnouncedDevServerUrl({
    readOutput: () => output,
    child,
    deadlineMs: 40_000,
  });

  // Opened before any request, and its first frame awaited, so the first build's reload cannot be missed.
  reloads = openReloadStream();
  await reloads.ready;
}, 120_000);

afterAll(async () => {
  reloads?.close();
  if (child) {
    // The child is spawned detached so the whole group can be signalled on POSIX; Windows has no process group here and
    // `process.kill(-pid)` throws, which left the dev server running and holding handles on the temp tree. Removing the
    // tree then failed with `EBUSY: resource busy or locked, rmdir ...` and failed the whole file before a single
    // assertion ran - which is what Windows has been reporting all night while every other suite passed.
    const exited = new Promise<void>((resolve) => {
      child!.once("exit", () => resolve());
    });
    try {
      if (process.platform === "win32") {
        child.kill();
      } else if (child.pid) {
        process.kill(-child.pid, "SIGTERM");
      }
    } catch {}
    await Promise.race([exited, sleep(10_000)]);
  }
  if (tempRoot) {
    // Retries as well as the exit wait: a killed process can still hold a handle for a moment on Windows.
    await rm(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}, 60_000);

/**
 * Rebuilds, counted on the server's own reload channel - the stream a browser listens to. A finished rebuild sends one
 * `event: reload`, so the count is the number of compiles a page would have reacted to.
 *
 * The subscription is opened in beforeAll and its first frame awaited: a fire-and-forget reader raced the first build and
 * lost it, which read as "the first build ran: expected 0 to be greater than 0". The build's temp config was the earlier
 * instrument and it measures config loads rather than compiles - true of this fixture and not in general, and one save
 * produced two of them 2 ms apart in review.
 */
interface ReloadStream {
  count: () => number;
  close: () => void;
  ready: Promise<void>;
}

function openReloadStream(): ReloadStream {
  const controller = new AbortController();
  let rebuilds = 0;
  let settled = false;
  let markReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  void (async () => {
    try {
      const response = await fetch(`${baseUrl}/__resux/dev-events`, { signal: controller.signal });
      const reader = response.body?.getReader();
      if (!reader) {
        settled = true;
        markReady();
        return;
      }
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        if (!settled) {
          settled = true;
          markReady();
        }
        rebuilds = (buffer.match(/event: reload/g) ?? []).length;
      }
    } catch {
      // Aborted by close(), which is the normal way this ends.
      if (!settled) {
        settled = true;
        markReady();
      }
    }
  })();
  return { count: () => rebuilds, close: () => controller.abort(), ready };
}

let reloads: ReloadStream | undefined;

const waitForOutput = async (condition: () => boolean, label: string) => {
  const deadline = Date.now() + 30_000;
  while (!condition() && Date.now() < deadline) {
    await sleep(100);
  }
  expect(condition(), `${label}. Server output:\n${output.slice(-2500)}`).toBe(true);
};

// The request's own build is not an idle rebuild: a request pulls modules in, the dev server compiles them, and on a
// cold cache that compile lands after the response has been read. So the quiet window opens only once the server has
// been quiet for three seconds, and the settle is asserted rather than assumed - a loop that never stops compiling
// never settles, so it fails here, naming the count, instead of passing a window it skipped.
const waitForQuiet = async (counter: { count: () => number }, quietMs: number, label: string) => {
  const deadline = Date.now() + 30_000;
  let seen = counter.count();
  let quietSince = Date.now();
  while (Date.now() < deadline) {
    await sleep(100);
    if (counter.count() !== seen) {
      seen = counter.count();
      quietSince = Date.now();
    }
    if (Date.now() - quietSince >= quietMs) {
      return;
    }
  }
  throw new Error(`${label}: the server never stopped rebuilding, ${seen} rebuilds and still counting. Server output:\n${output.slice(-2500)}`);
};

const waitForCountAbove = async (counter: { count: () => number }, above: number, label: string) => {
  const deadline = Date.now() + 30_000;
  while (counter.count() <= above && Date.now() < deadline) {
    await sleep(100);
  }
  expect(counter.count(), `${label}. Server output:\n${output.slice(-2500)}`).toBeGreaterThan(above);
};

it("rebuilds once for one save, and not at all while nothing changes", async () => {
  const counter = reloads!;
  try {
    // The first request builds the app once. That build is asserted on the line the server prints, not on the reload
    // channel: notifyDevReloadClients("reload") has one call site, inside the file-change path, so a build triggered by a
    // request sends no frame by construction and waiting for one here would fail on every machine.
    const response = await fetch(`${baseUrl}/`).then((result) => result.text());
    expect(response).toContain("one compile per save");
    await waitForOutput(() => /\[resux\] compiled in /.test(output), "the first build ran");

    // Nothing is edited and nothing is requested: no rebuild may happen. This is the loop that made the dev server
    // rebuild twice a second forever.
    await waitForQuiet(counter, 3000, "the server settles after the first request");
    const afterFirstBuild = counter.count();
    await sleep(2000);
    // The server output is in the message because this assertion has now failed on CI twice with a single reload and
    // no other evidence: the captured log is what says whether a second compile happened and what it printed.
    expect(counter.count(), `no rebuild without an edit or a request. Server output:\n${output.slice(-2500)}`).toBe(afterFirstBuild);

    // One save.
    await writeFile(path.join(appRoot, "pages", "index.vue"), `${PAGE}\n<!-- one save -->\n`, "utf8");
    await waitForCountAbove(counter, afterFirstBuild, "one save rebuilds");
    const afterSave = counter.count();
    await sleep(2000);
    expect(counter.count() - afterFirstBuild, `one save, one rebuild (saw ${afterSave - afterFirstBuild})`).toBe(1);
  } finally {
    // The stream is shared, so it is closed once in afterAll rather than per test.
    void counter;
  }
}, 120_000);

// A mtime is a maximum, so a deletion can only lower it: once the root's own mtime stopped counting, a file deleted at
// the app root and a top-level directory renamed away both left every remaining entry where it was and the poller saw
// nothing. These two are the cases that regression broke, end to end, on the path this poller exists for.

it("rebuilds once when a file at the app root is deleted", async () => {
  const counter = reloads!;
  try {
    await fetch(`${baseUrl}/`).then((response) => response.text());
    const marker = path.join(appRoot, "notes.md");
    await writeFile(marker, "kept\n", "utf8");
    await sleep(2000);
    const beforeDelete = counter.count();
    await rm(marker, { force: true });
    await waitForCountAbove(counter, beforeDelete, "deleting a file at the root rebuilds");
    const afterDelete = counter.count();
    await sleep(2000);
    expect(counter.count() - beforeDelete, `one deletion, one rebuild (saw ${afterDelete - beforeDelete})`).toBe(1);
  } finally {
    // The stream is shared, so it is closed once in afterAll rather than per test.
    void counter;
  }
}, 120_000);

it("rebuilds once when a top-level directory is renamed away", async () => {
  const counter = reloads!;
  try {
    await fetch(`${baseUrl}/`).then((response) => response.text());
    const directory = path.join(appRoot, "notes");
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "kept.md"), "kept\n", "utf8");
    await sleep(2000);
    const beforeRename = counter.count();
    await rename(directory, path.join(appRoot, "notes-away"));
    await waitForCountAbove(counter, beforeRename, "renaming a top-level directory rebuilds");
    const afterRename = counter.count();
    await sleep(2000);
    expect(counter.count() - beforeRename, `one rename, one rebuild (saw ${afterRename - beforeRename})`).toBe(1);
  } finally {
    // The stream is shared, so it is closed once in afterAll rather than per test.
    void counter;
  }
}, 120_000);
