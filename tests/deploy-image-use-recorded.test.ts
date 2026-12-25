import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

// Two facts, both measured on a real build and a real server, because both decide what the deploy does about an app that
// renders images and ships without the optimizer:
//
// 1. The build records image use for the components it actually ships. `<ResuxImg>` renders
//    `<img src="/__resux/image?src=...&w=64">`, so it asks the endpoint for a transform - and a build that recorded no
//    image use for a page like that deployed with no optimizer and answered 501 on every image on the page, silently.
//    `<ResuxImage>` is not a tag this framework renders, so a record built on that name missed the component the docs
//    teach.
//
// 2. The deploy does not refuse that artifact, and the endpoint is not dead for every request: one that asks for no
//    transform is served unchanged from the source, and only one that asks for a transform answers 501. An app whose
//    images are built for another provider never reaches this endpoint at all. So "no optimizer" is a warning to state
//    precisely, not a deploy to fail - failing it would fail apps that work.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const signingSecret = "0123456789abcdef0123456789abcdef";
/** The packages the deploy carries. None of them is installed in the app below: that is the case under test. */
const optimizerPackages = new Set(["sharp", "detect-libc", "semver", "@img"]);
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH/9Z0WAAAAAElFTkSuQmCC",
  "base64",
);

const roots: string[] = [];
const children: ChildProcess[] = [];

afterEach(async () => {
  // Killed and removed in the same tick, this file went red on windows-latest: the child's mapped files - the server
  // bundle and sharp's native module under `node_modules` - hold the directory until the process has actually exited,
  // so `rmdir` answered `EBUSY: resource busy or locked` on a test that had already passed. Linux unlinks whether the
  // process is alive or not, which is why only the Windows runner saw it. Wait for the exit, then retry the removal
  // while the OS still says the tree is in use.
  await Promise.all(children.splice(0).map((child) => waitForExit(child)));
  for (const root of roots.splice(0)) {
    await removeWhenFree(root);
  }
});

/** Waits for a killed child to be gone, so the removal that follows is not racing the process that held the files. */
function waitForExit(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

/** Removes a tree, retrying while the OS still says it is in use. A file that is still locked is not a test failure. */
async function removeWhenFree(target: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rm(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 20 || (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY")) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** A port this test owns, taken before the build so the app can state its own origin. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", () => resolve()));
  const address = probe.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function scaffold(page: string): Promise<{ root: string; port: number }> {
  const port = await freePort();
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-use-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-app", private: true, type: "module" }), "utf8");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "public"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), page, "utf8");
  await writeFile(path.join(root, "public", "probe.png"), png);
  // The media endpoints resolve a same-origin source against the app's own origin, so a production build served on
  // loopback has to state one; without it the endpoint refuses its own source and the measurement says nothing about
  // the optimizer.
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ siteUrl: "http://127.0.0.1:${port}", deploy: { target: "node" } });\n`,
    "utf8",
  );
  // The app resolves `resuxjs` to this checkout and everything else to the repository's installed packages, with the
  // optimizer's packages deliberately left out: the deploy copies what the app has installed, and this app has none.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(root, "node_modules", "resuxjs"), "dir");
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry === "resuxjs" || optimizerPackages.has(entry)) continue;
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(root, "node_modules", entry), "dir").catch(() => undefined);
  }
  return { root, port };
}

function build(root: string): { status: number | null; output: string } {
  const result = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 180_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret },
  });
  return { status: result.status, output: `${result.stdout}\n${result.stderr}` };
}

/** The built artifact, started the way a host starts it. */
async function serve(root: string, port: number): Promise<{ base: string; log: () => string }> {
  const child = spawn(process.execPath, [path.join(root, ".output", "server", "index.mjs")], {
    cwd: root,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret, PORT: String(port), HOST: "127.0.0.1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  let log = "";
  const listening = new Promise<boolean>((resolve) => {
    const onData = (chunk: Buffer): void => {
      log += String(chunk);
      if (/Listening on http/.test(log)) resolve(true);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", (chunk: Buffer) => { log += String(chunk); });
    child.on("exit", (code) => { log += `[exit ${code}]`; resolve(false); });
    setTimeout(() => resolve(/Listening on http/.test(log)), 60_000);
  });
  const started = await listening;
  if (!started) throw new Error(`the artifact did not start listening:\n${log.slice(-2000)}`);
  return { base: `http://127.0.0.1:${port}`, log: () => log };
}

const imagePage = '<template><main><h1>hi</h1><ResuxImg src="/probe.png" width="64" alt="probe" /></main></template>\n';

it("records image use for a page that renders <ResuxImg>, so the deploy says what is missing", async () => {
  const { root } = await scaffold(imagePage);
  const { status, output } = build(root);
  expect(status, output).toBe(0);
  const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
  expect(manifest, "a page whose only image is <ResuxImg> recorded no image use").toContain(
    "export const usesImagePipeline = true;",
  );
  // The line has to name what breaks and what does not: this deploy succeeds, and saying it answers 501 on its first
  // request is wrong for a request that asks for no transform.
  expect(output, "the deploy carried no optimizer for a build that uses images and said nothing about it").toMatch(
    /this build recorded that the app uses the image pipeline, and none of the optimizer's packages/,
  );
  for (const name of ["sharp", "@img/colour", "detect-libc", "semver"]) {
    expect(output, `the line does not name ${name}, so it cannot say what to install`).toContain(name);
  }
  expect(output).toContain("answers 501");
  expect(output).toContain("a request that asks for none is served unchanged");
  expect(output).toContain("The deploy succeeded and nothing was changed");
}, 240_000);

it("serves a request that asks for no transform, and answers 501 only for one that does", async () => {
  const { root, port } = await scaffold(imagePage);
  const { status, output } = build(root);
  // The deploy does not refuse this artifact: whether an app may ship without the optimizer is the owner's decision,
  // and an app whose images are built for another provider, or that asks for no transform, works without it.
  expect(status, output).toBe(0);
  expect(
    await stat(path.join(root, ".output", "server", "node_modules", "sharp")).then(() => true, () => false),
    "the fixture was supposed to ship no optimizer",
  ).toBe(false);

  const server = await serve(root, port);
  const plain = await fetch(`${server.base}/__resux/image?src=/probe.png`);
  const plainBody = Buffer.from(await plain.arrayBuffer());
  expect(plain.status, `no-transform request answered ${plain.status}: ${plainBody.toString("utf8").slice(0, 300)}`).toBe(200);
  expect(plain.headers.get("content-type")).toContain("image/png");
  expect(plainBody.equals(png), "the unchanged source bytes were not what the endpoint served").toBe(true);

  const transformed = await fetch(`${server.base}/__resux/image?src=/probe.png&w=32&f=webp`);
  const transformedBody = await transformed.text();
  expect(transformed.status, `transform request answered ${transformed.status}`).toBe(501);
  expect(transformedBody).toContain("does not carry the Resux image optimizer");

  // The page's own image is the transform request the artifact cannot serve, which is why the deploy has to say so.
  const html = await fetch(`${server.base}/`).then((response) => response.text());
  expect(html).toMatch(/<img src="\/__resux\/image\?src=%2Fprobe\.png&amp;w=64"/);
}, 240_000);

it("records image use for a hand-written endpoint URL, which no component name would catch", async () => {
  // A template can name the endpoint itself. Nothing in the page is an identifier the record could see, and the URL it
  // writes is a transform request, so a build that recorded nothing here deployed with no optimizer and answered 501.
  const { root, port } = await scaffold(
    '<template><main><h1>hi</h1><img src="/__resux/image?src=/probe.png&w=64" alt="probe" /></main></template>\n',
  );
  const { status, output } = build(root);
  expect(status, output).toBe(0);
  const manifest = await readFile(path.join(root, ".resux", "server", "manifest.mjs"), "utf8");
  expect(manifest, "a hand-written /__resux/image URL recorded no image use").toContain(
    "export const usesImagePipeline = true;",
  );
  expect(output).toMatch(/this build recorded that the app uses the image pipeline/);

  // And the URL the page carries is a transform request the artifact cannot serve, which is why the record has to see it.
  const server = await serve(root, port);
  const response = await fetch(`${server.base}/__resux/image?src=/probe.png&w=64`);
  expect(response.status, "the hand-written URL was supposed to be a transform request").toBe(501);
}, 240_000);
