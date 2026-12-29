import { spawn, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DEV_CHANGE_COALESCE_MS } from "../src/dev-watch.js";
import { waitForQuiet } from "./helpers/dev-server-quiet.ts";
import { waitForAnnouncedDevServerUrlWithPortRetry } from "./helpers/dev-server-url.ts";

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

  // An explicit --port is refused when something else took it between the probe and the bind, so an attempt that loses
  // that race starts again on a fresh port rather than failing the file. The announcement is the only address worth
  // trusting, and the retry returns the one the attempt that answered actually announced.
  const started = await waitForAnnouncedDevServerUrlWithPortRetry({
    deadlineMs: 40_000,
    start: async () => {
      const port = await freePort();
      const attemptUrl = `http://127.0.0.1:${port}`;
      output = "";
      // --host 127.0.0.1 so the announced address is the one a request can be sent to: without it the child binds every
      // interface and announces [::], and a test that dials the port it asked for is talking to a socket it never held.
      const attemptChild = spawn(process.execPath, [cliBin, "dev", ".", "--port", String(port), "--host", "127.0.0.1"], {
        cwd: appRoot,
        detached: true,
        env: {
          ...process.env,
          NODE_ENV: "development",
          RESUX_HALAL_REPORT_SIGNING_SECRET: "resux-dev-one-compile-secret-0123456789",
          APP_ORIGIN: attemptUrl,
          // The drained line is off by default so a rebuild keeps printing one line; this test is the reason it exists.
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
  baseUrl = started.url;

  // Opened before any request, and its first frame awaited, so the first build's reload cannot be missed.
  reloads = openReloadStream();
  await reloads.ready;
}, 120_000);

/**
 * Ends one dev server attempt, whichever one it is: a retried attempt must not keep the scaffold or the port.
 *
 * The child is spawned detached so the whole group can be signalled on POSIX; Windows has no process group here and
 * `process.kill(-pid)` throws, which left the dev server running and holding handles on the temp tree. Removing the
 * tree then failed with `EBUSY: resource busy or locked, rmdir ...` and failed the whole file before a single
 * assertion ran - which is what Windows has been reporting all night while every other suite passed.
 */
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
  reloads?.close();
  if (child) {
    await stopChild(child);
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


/** Compiles the server has reported, whatever triggered them. */
const compileCount = () => (output.match(/\[resux\] compiled in /g) ?? []).length;

/** Drained points the server has reported: a build finished and nothing was left to build. */
const idleCount = () => (output.match(/\[resux\] dev idle/g) ?? []).length;

const waitForIdleAbove = async (above: number, label: string) => {
  const deadline = Date.now() + 30_000;
  while (idleCount() <= above && Date.now() < deadline) {
    await sleep(100);
  }
  expect(idleCount(), `${label}. Server output:\n${output.slice(-2500)}`).toBeGreaterThan(above);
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
    // The startup compile is the only one the app gets before anyone edits anything, and the request is served from
    // it. It is asserted on the line the server prints, not on the reload channel: notifyDevReloadClients("reload") has
    // one call site, inside the file-change path, so a build triggered by a request sends no frame by construction.
    const response = await fetch(`${baseUrl}/`).then((result) => result.text());
    expect(response).toContain("one compile per save");
    await waitForOutput(() => /\[resux\] compiled in /.test(output), "the first build ran");

    // The server says when it has drained, and that is the point the window starts from. It used to start from a sleep:
    // on CI a compile landed inside that sleep and the counter went 0 then 1, which reads as "rebuilt with nothing
    // edited" and was in fact a build that had not finished when the window opened. A drained point cannot be followed
    // by a build the server had already started. The line itself comes from the startup compile, which is the drained
    // point the first request is served from.
    await waitForIdleAbove(0, "the server reports the startup build has drained");

    // One compile, and the request did not add one. The dev server used to compile the app twice before anyone had
    // touched it: the startup build never recorded the tree it had just built, so the first call - whichever it was -
    // found the whole app newer than a baseline of zero and built it again. This is the assertion that catches that
    // coming back, and it costs one line because the count is already being taken.
    expect(compileCount(), `the startup build is the only compile before an edit. Server output:\n${output.slice(-2500)}`).toBe(1);
    const afterFirstBuild = counter.count();
    const idlesAfterFirst = idleCount();
    const compilesAfterFirst = compileCount();
    // Nothing is edited and nothing is requested: no build may happen at all. A build prints a completion line and a
    // drained line, so either one moving is the loop this test guards - and the compile count catches a build that
    // sends no reload frame, which the counter alone cannot see. waitForQuiet watches both for the whole window.
    await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "no build without an edit or a request" });
    expect(compileCount(), `no compile without an edit or a request. Server output:\n${output.slice(-2500)}`).toBe(compilesAfterFirst);
    expect(idleCount(), `no build without an edit or a request. Server output:\n${output.slice(-2500)}`).toBe(idlesAfterFirst);
    expect(counter.count(), `no rebuild without an edit or a request. Server output:\n${output.slice(-2500)}`).toBe(afterFirstBuild);

    // One save, one rebuild, and the save is the only thing that can have caused it: the window opens at a drained
    // point and closes at the next one, so nothing else can land inside it.
    await writeFile(path.join(appRoot, "pages", "index.vue"), `${PAGE}\n<!-- one save -->\n`, "utf8");
    await waitForIdleAbove(idlesAfterFirst, "the server reports it is idle after the save");
    const compiles = compileCount() - compilesAfterFirst;
    const rebuilds = counter.count() - afterFirstBuild;
    expect(compiles, `one save, one compile (saw ${compiles}). Server output:\n${output.slice(-2500)}`).toBe(1);
    expect(rebuilds, `one save, one reload (saw ${rebuilds}). Server output:\n${output.slice(-2500)}`).toBe(1);
  } finally {
    // The stream is shared, so it is closed once in afterAll rather than per test.
    void counter;
  }
}, 120_000);

// A mtime is a maximum, so a deletion can only lower it: once the root's own mtime stopped counting, a file deleted at
// the app root and a top-level directory renamed away both left every remaining entry where it was and the poller saw
// nothing. These two are the cases that regression broke, end to end, on the path this poller exists for.

// A save is a save whatever the clock says. `cp -p`, `rsync -t` and restoring a backup all write new content and leave
// the file's old mtime in place. A watcher that decides by mtime drops those silently, and the person is left with a
// page that never updates - a worse outcome than a rebuild too many, because nothing on screen says anything happened.
// This writes new content over a page and then puts its old mtime back, which is the shape those tools produce.
it("rebuilds once for a save that keeps the file's old mtime", async () => {
  const counter = reloads!;
  const pagePath = path.join(appRoot, "pages", "index.vue");
  await fetch(`${baseUrl}/`).then((response) => response.text());
  // The request pulls modules in and the server compiles them, so the baseline is taken only once the server has gone
  // quiet. There is no new drained line to wait for when the request is served from the build already on disk, so the
  // condition is quiet itself - and unlike the sleep it replaces, a server that never settles fails here.
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const before = counter.count();
  const beforeStat = await stat(pagePath);
  const content = await readFile(pagePath, "utf8");
  await writeFile(pagePath, `${content}\n<!-- preserved mtime -->\n`, "utf8");
  const olderTime = new Date(beforeStat.mtimeMs - 60_000);
  await utimes(pagePath, olderTime, olderTime);
  const afterStat = await stat(pagePath);
  expect(afterStat.mtimeMs, "the save kept an mtime older than the one before it").toBeLessThan(beforeStat.mtimeMs);
  await waitForCountAbove(counter, before, "a save that keeps the old mtime still rebuilds");
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "one save, one rebuild, and then quiet" });
  expect(counter.count() - before, `one save, one rebuild (saw ${counter.count() - before}). Server output:\n${output.slice(-2500)}`).toBe(1);
}, 120_000);

// The write and the time restore of one mtime-preserving save do not reach the watchers together, and how far apart they
// land is the machine's business. On macOS they landed on either side of the queue's coalescing window and the app
// compiled the same content twice - run 24 of the macOS portability workflow, issue #1178 - while Linux happened to
// deliver both inside it. The window is deliberately straddled here, and the save must still cost one rebuild, because
// the second event carries the content the first build already compiled.
it("rebuilds once when a save's write and time restore reach the watchers separately", async () => {
  const counter = reloads!;
  const pagePath = path.join(appRoot, "pages", "index.vue");
  await fetch(`${baseUrl}/`).then((response) => response.text());
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const before = counter.count();
  const compilesBefore = compileCount();
  const beforeStat = await stat(pagePath);
  const content = await readFile(pagePath, "utf8");
  await writeFile(pagePath, `${content}\n<!-- straddled mtime -->\n`, "utf8");
  // Past the coalescing window on purpose: these are two events, not one, which is the shape macOS delivers for this
  // save. The delay is derived from the window rather than written as a number, so a window that moves moves this too.
  await sleep(DEV_CHANGE_COALESCE_MS * 3);
  const olderTime = new Date(beforeStat.mtimeMs - 60_000);
  await utimes(pagePath, olderTime, olderTime);
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "one save, one rebuild, and then quiet" });
  const compiles = compileCount() - compilesBefore;
  const rebuilds = counter.count() - before;
  expect(compiles, `one save, one compile (saw ${compiles}). Server output:\n${output.slice(-2500)}`).toBe(1);
  expect(rebuilds, `one save, one reload (saw ${rebuilds}). Server output:\n${output.slice(-2500)}`).toBe(1);
}, 120_000);

// The same invariant from the other side, and without a clock: the second half of a save arriving after the build it
// belongs to has finished. Nothing about the content changed between the two operations, so the build the first one
// caused is the build for both - and a compile here is work nobody asked for, which is the rebuild noise #1021 exists
// to stop. A save that changes the bytes still rebuilds; that is the mtime case above.
it("does not rebuild when the second half of a save arrives after its rebuild", async () => {
  const counter = reloads!;
  const pagePath = path.join(appRoot, "pages", "index.vue");
  await fetch(`${baseUrl}/`).then((response) => response.text());
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const content = await readFile(pagePath, "utf8");
  const beforeSave = counter.count();
  await writeFile(pagePath, `${content}\n<!-- restore arrives later -->\n`, "utf8");
  await waitForCountAbove(counter, beforeSave, "the save rebuilds");
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the save's rebuild has finished" });
  const afterSave = counter.count();
  const compilesAfterSave = compileCount();
  const savedStat = await stat(pagePath);
  const olderTime = new Date(savedStat.mtimeMs - 60_000);
  await utimes(pagePath, olderTime, olderTime);
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 3000, label: "the time restore adds no build of its own" });
  const compiles = compileCount() - compilesAfterSave;
  const rebuilds = counter.count() - afterSave;
  expect(compiles, `a time restore with no content change costs no compile (saw ${compiles}). Server output:\n${output.slice(-2500)}`).toBe(0);
  expect(rebuilds, `a time restore with no content change costs no reload (saw ${rebuilds}). Server output:\n${output.slice(-2500)}`).toBe(0);
}, 120_000);

// The other side of the record, and the one that must not be reasoned about only: a save that lands while a build is
// running must still be built. The build may have read either version of the file, so nothing is claimed about what it
// compiled and the next event for that path rebuilds. What proves it is what a person would see: the page they are
// served carries the content they last saved, not the content the earlier build happened to compile.
it("rebuilds for a save that lands while a build is running", async () => {
  const counter = reloads!;
  const pagePath = path.join(appRoot, "pages", "index.vue");
  const page = (heading: string) => `<template>\n  <main>\n    <h1>${heading}</h1>\n  </main>\n</template>\n`;
  await fetch(`${baseUrl}/`).then((response) => response.text());
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const before = counter.count();
  await writeFile(pagePath, page("saved mid-build"), "utf8");
  // Past the coalescing window so the first build has started, and early enough to land inside it: the second save is
  // a different content while a build is in flight, which is the case where no claim may be recorded.
  await sleep(DEV_CHANGE_COALESCE_MS * 2);
  await writeFile(pagePath, page("the later save wins"), "utf8");
  await waitForCountAbove(counter, before, "the saves rebuild");
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the saves have settled" });
  const html = await fetch(`${baseUrl}/`).then((response) => response.text());
  expect(html, `the page carries the last save, not the one an earlier build may have compiled. Server output:\n${output.slice(-2500)}`).toContain("the later save wins");
  expect(counter.count() - before, `both saves cost a rebuild (saw ${counter.count() - before}). Server output:\n${output.slice(-2500)}`).toBeGreaterThan(0);
}, 120_000);

// A dependency tree is not source. The watcher's ignore predicate keeps node_modules out of the events; the walk that
// decides whether a call needs a build was letting the directory entry itself in, so anything that added or removed an
// entry inside it - an install, or Vite writing node_modules/.vite on a cold start - moved its mtime and read as a save.
// That is the shape that compiled the app twice on CI before anyone had edited anything.
it("does not rebuild when node_modules' own mtime moves and nothing else changes", async () => {
  const counter = reloads!;
  await fetch(`${baseUrl}/`).then((response) => response.text());
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const before = counter.count();
  const compilesBefore = compileCount();
  const modules = path.join(appRoot, "node_modules");
  const now = new Date();
  await utimes(modules, now, now);
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "no rebuild for a node_modules mtime" });
  expect(counter.count() - before, `no rebuild for a node_modules mtime (saw ${counter.count() - before})`).toBe(0);
  expect(compileCount(), `no compile for a node_modules mtime. Server output:\n${output.slice(-2500)}`).toBe(compilesBefore);
}, 120_000);

// A dependency change is not a source change. The running server holds the old module graph and Vite's optimizer cache,
// so a compile cannot pick new packages up - rebuilding would only say that something happened. The dev server says the
// dependency tree changed and a restart is what picks it up, and it does not build for it.
it("says the dependency tree changed instead of rebuilding when a lockfile moves", async () => {
  const counter = reloads!;
  await fetch(`${baseUrl}/`).then((response) => response.text());
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "the request's build has settled" });
  const before = counter.count();
  const compilesBefore = compileCount();
  await writeFile(path.join(appRoot, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, changed: Date.now() }), "utf8");
  await waitForOutput(() => /package-lock\.json changed/.test(output), "the lockfile notice printed");
  await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "no rebuild for a lockfile change" });
  expect(compileCount(), `no compile for a lockfile change. Server output:\n${output.slice(-2500)}`).toBe(compilesBefore);
  expect(counter.count() - before, `no rebuild for a lockfile change (saw ${counter.count() - before})`).toBe(0);
}, 120_000);

it("rebuilds once when a file at the app root is deleted", async () => {
  const counter = reloads!;
  try {
    await fetch(`${baseUrl}/`).then((response) => response.text());
    const marker = path.join(appRoot, "notes.md");
    const beforeMarker = counter.count();
    await writeFile(marker, "kept\n", "utf8");
    // The new file at the root is a save, so its rebuild is waited for by count instead of slept through.
    await waitForCountAbove(counter, beforeMarker, "writing a file at the root rebuilds");
    const beforeDelete = counter.count();
    await rm(marker, { force: true });
    await waitForCountAbove(counter, beforeDelete, "deleting a file at the root rebuilds");
    const afterDelete = counter.count();
    await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "one deletion, one rebuild, and then quiet" });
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
    const beforeDirectory = counter.count();
    await writeFile(path.join(directory, "kept.md"), "kept\n", "utf8");
    await waitForCountAbove(counter, beforeDirectory, "writing a file in the new directory rebuilds");
    const beforeRename = counter.count();
    await rename(directory, path.join(appRoot, "notes-away"));
    await waitForCountAbove(counter, beforeRename, "renaming a top-level directory rebuilds");
    const afterRename = counter.count();
    await waitForQuiet({ signals: [{ name: "reloads", count: () => counter.count() }, { name: "compiles", count: compileCount }], readOutput: () => output, quietMs: 2000, label: "one rename, one rebuild, and then quiet" });
    expect(counter.count() - beforeRename, `one rename, one rebuild (saw ${afterRename - beforeRename})`).toBe(1);
  } finally {
    // The stream is shared, so it is closed once in afterAll rather than per test.
    void counter;
  }
}, 120_000);
