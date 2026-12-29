import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freePort } from "./helpers/free-port.ts";

// The same property tests/media-credentialed-cache.test.ts holds, measured on the server a user runs.
//
// That file starts createResuxNodeHandler in-process against an app root. Every media credential test does, and the one
// test that runs a built artifact starts .output/server/index.mjs directly. Nothing started the CLI, so nothing covered
// the shape `resux start` actually serves. This file does: a scaffolded app, built and started through dist/bin.js, one
// server for the whole file.
//
// Two cases, and the second is not optional. A fix that simply turned the cache off would pass the first one and lose
// the cache for everyone, so the anonymous fetch of a public source still has to write its entry and answer the next
// request from it.
//
// The property itself, in the words the endpoint's own code uses: a fetch that carried a credential leaves nothing
// another visitor can be answered from, and a fetch that carried none caches exactly as before.

const repoRoot = path.resolve(import.meta.dirname, "..");
const cliBin = path.join(repoRoot, "dist", "bin.js");
const signingSecret = "0123456789abcdef0123456789abcdef";
const SESSION_COOKIE = "session=visitor";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH/9Z0WAAAAAElFTkSuQmCC",
  "base64",
);

const protectedRoute = [
  "import { defineEventHandler } from \"h3\";",
  `const png = Buffer.from(${JSON.stringify(png.toString("base64"))}, "base64");`,
  "export default defineEventHandler((event) => {",
  "  const cookie = String(event.node.req.headers.cookie ?? \"\");",
  "  if (!cookie.includes(\"session=\")) {",
  "    return new Response(JSON.stringify({ error: \"unauthorized\" }), {",
  "      status: 401,",
  "      headers: { \"content-type\": \"application/json; charset=utf-8\" },",
  "    });",
  "  }",
  "  return new Response(png, { status: 200, headers: { \"content-type\": \"image/png\" } });",
  "});",
  "",
].join("\n");

let root = "";
let base = "";
let server: ChildProcess | undefined;
let serverLog = "";
let generatedImageRoutePath: (source: string, width: number) => string;

/** The generated-media URL for a transform, built by the same function the artifact uses. */
function generatedUrl(source: string, width: number): { url: string; diskPath: string } {
  const routePath = generatedImageRoutePath(source, width);
  const query = new URLSearchParams({ src: source, w: String(width), cache: "1" });
  return {
    url: `${base}${routePath}?${query.toString()}`,
    diskPath: path.join(root, "public", routePath.replace(/^\//, "")),
  };
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function scaffold(port: number): Promise<string> {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-media-cli-"));
  await writeFile(
    path.join(appRoot, "package.json"),
    JSON.stringify({ name: "media-cli-app", private: true, type: "module" }),
    "utf8",
  );
  await mkdir(path.join(appRoot, "pages"), { recursive: true });
  await mkdir(path.join(appRoot, "public", "img"), { recursive: true });
  await mkdir(path.join(appRoot, "server", "api"), { recursive: true });
  await writeFile(
    path.join(appRoot, "pages", "index.vue"),
    '<template><main><h1>media</h1></main></template>\n',
    "utf8",
  );
  await writeFile(path.join(appRoot, "public", "img", "source.png"), png);
  await writeFile(path.join(appRoot, "server", "api", "protected-image.get.ts"), protectedRoute, "utf8");
  // A source on the app's own origin is only fetched when the app states that origin, so a production build served on
  // loopback has to declare one. Without it the endpoint refuses its own source and the measurement says nothing.
  await writeFile(
    path.join(appRoot, "resux.config.ts"),
    `export default defineResuxConfig({ siteUrl: "http://127.0.0.1:${port}", deploy: { target: "node" } });\n`,
    "utf8",
  );
  // The app resolves `resuxjs` to this checkout's package build and everything else to the repository's installed
  // packages. The point of the file is the artifact, so the framework is linked as a package, not imported from src.
  await mkdir(path.join(appRoot, "node_modules"), { recursive: true });
  await symlink(repoRoot, path.join(appRoot, "node_modules", "resuxjs"), "dir");
  const { readdir } = await import("node:fs/promises");
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry === "resuxjs") continue;
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(appRoot, "node_modules", entry), "dir")
      .catch(() => undefined);
  }
  return appRoot;
}

beforeAll(async () => {
  const port = await freePort();
  root = await scaffold(port);
  const built = spawnSync(process.execPath, [cliBin, "build"], {
    cwd: root,
    encoding: "utf8",
    timeout: 240_000,
    maxBuffer: 32 * 1024 * 1024,
    env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret },
  });
  if (built.status !== 0) {
    throw new Error(`the app did not build:\n${built.stdout}\n${built.stderr}`);
  }
  server = spawn(process.execPath, [cliBin, "start", "--host", "127.0.0.1"], {
    cwd: root,
    env: { ...process.env, PORT: String(port), RESUX_HALAL_REPORT_SIGNING_SECRET: signingSecret },
    stdio: ["ignore", "pipe", "pipe"],
  });
  server.stdout?.on("data", (chunk: Buffer) => { serverLog += String(chunk); });
  server.stderr?.on("data", (chunk: Buffer) => { serverLog += String(chunk); });
  base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60_000;
  let up = false;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${base}/`);
      if (response.ok) {
        up = true;
        break;
      }
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!up) {
    throw new Error(`resux start did not serve the app:\n${serverLog.slice(-3000)}`);
  }
  const runtime = await import(pathToFileURL(path.join(repoRoot, "dist", "server", "runtime.js")).href);
  generatedImageRoutePath = (source: string, width: number): string =>
    runtime.createGeneratedImageRoutePath(source, undefined, undefined, { width });
}, 300_000);

afterAll(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 10_000);
      server?.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
    server.kill("SIGTERM");
    await exited;
  }
  for (let attempt = 0; root && attempt < 20; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EBUSY" && code !== "EPERM" && code !== "ENOTEMPTY") throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
});

describe("a media fetch on the server a user starts", () => {
  it("answers a credentialed fetch of a protected source without leaving an entry another request is served from", async () => {
    const { url, diskPath } = generatedUrl("/api/protected-image", 32);
    const response = await fetch(url, { headers: { cookie: SESSION_COOKIE } });
    expect(response.status, `the credentialed fetch answered ${response.status}`).toBe(200);
    expect(response.headers.get("cache-control") ?? "", "a credentialed answer was marked publicly cacheable").not.toContain("public");
    expect(response.headers.get("x-resux-cache"), "a credentialed answer was answered from the shared cache").not.toBe("hit");
    expect(await exists(diskPath), `a credentialed fetch wrote ${diskPath}`).toBe(false);
    expect(await exists(`${diskPath}.meta.json`), "a credentialed fetch wrote a metadata sidecar").toBe(false);
  });

  it("does not answer the same URL for a request with no credential", async () => {
    const { url } = generatedUrl("/api/protected-image", 32);
    const response = await fetch(url);
    const body = await response.text();
    expect(response.status, `an anonymous request for a protected source answered ${response.status}: ${body.slice(0, 200)}`).toBe(401);
    expect(response.headers.get("x-resux-cache"), "an anonymous request was answered from a credentialed entry").not.toBe("hit");
  });

  it("still writes its entry for a public source and answers the next request from it", async () => {
    const { url, diskPath } = generatedUrl("/img/source.png", 48);
    const first = await fetch(url);
    expect(first.status, `the first anonymous fetch answered ${first.status}`).toBe(200);
    expect(await exists(diskPath), "an anonymous fetch of a public source wrote no entry, so the cache is off rather than guarded").toBe(true);
    expect(await exists(`${diskPath}.meta.json`), "an anonymous fetch wrote no metadata sidecar").toBe(true);
    const second = await fetch(url);
    expect(second.status, `the second anonymous fetch answered ${second.status}`).toBe(200);
    expect(second.headers.get("x-resux-cache"), "the second anonymous fetch was not answered from the entry").toBe("hit");
    expect(second.headers.get("cache-control") ?? "").toContain("public");
  });
});
