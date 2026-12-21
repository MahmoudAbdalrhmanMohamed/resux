import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { cp, mkdir, mkdtemp, readdir, rm, symlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// What a deploy ships is what the server imports. The build toolchain is not part of that, and nothing under
// .output/server imports it: the server bundle's only path to Nitro is the framework's own build code, which an app's
// handler reaches through `resuxjs/node`.
//
// A resolution the deploy tracer could follow from there once cost every deploy 25 MB. The app-root nitropack was
// traced as a dependency, so Nitro copied it and its whole tree - @esbuild's 11 MB platform binary, the rollup plugin
// set, @vercel/nft - into .output/server/node_modules, and the default template went from 14 MB and 14 packages to
// 39 MB and 197. This holds the artifact at what the server actually needs.
//
// The app root here has a flat node_modules, which is what npm installs and the shape where the app owns a nitropack.
// Under a strict installer the app root cannot see one, and that shape would pass this without testing it.

const repoRoot = path.resolve(import.meta.dirname, "..");
const SECRET = "resux-deploy-artifact-verification-secret-0123456789";

/** The packages a deploy artifact must never carry: the build toolchain, by the names a reader would recognise. */
const BUILD_TOOLCHAIN = [/^@esbuild(\/|$)/, /^esbuild$/, /^rollup$/, /^@rollup\//, /^@vercel\/nft$/, /^nitropack$/, /^typescript$/];

/**
 * An app installed the way npm leaves one: the framework in its own node_modules as a real directory, and every other
 * package the repository resolved sitting flat at the app root. No network and no packing - the framework's manifest and
 * its build are copied, which is what the build reads - and a real directory rather than a link, because the build
 * refuses to treat a linked checkout as an install.
 */
async function installedApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-size-"));
  const scaffold = spawnSync(
    process.execPath,
    [path.join(repoRoot, "dist", "create.js"), "app", "--template", "default", "--yes", "--no-install"],
    { cwd: root, encoding: "utf8" },
  );
  expect(scaffold.status, scaffold.stderr).toBe(0);
  const app = path.join(root, "app");
  const framework = path.join(app, "node_modules", "resuxjs");
  await mkdir(framework, { recursive: true });
  await cp(path.join(repoRoot, "package.json"), path.join(framework, "package.json"));
  await cp(path.join(repoRoot, "dist"), path.join(framework, "dist"), { recursive: true });
  for (const entry of await readdir(path.join(repoRoot, "node_modules"))) {
    if (entry.startsWith(".")) continue;
    // A junction, so the same call works on Windows without the privilege a directory symlink needs; Node ignores the
    // type on POSIX, where this is an ordinary directory symlink.
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(app, "node_modules", entry), "junction");
  }
  return app;
}


/** A port nothing is listening on, so a parallel run cannot collide with this one. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/**
 * Waits for a killed child to be gone, so the removal that follows is not racing the process that held the files.
 *
 * Windows keeps a directory busy for a moment after the process in it is dead, and killing and removing in the same
 * tick turned this file red on windows-latest once with `EBUSY: resource busy or locked, rmdir ...\.output\server`.
 */
function waitForExit(child: { exitCode: number | null; once: (event: "exit", listener: () => void) => unknown }): Promise<void> {
  if (child.exitCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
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

/** The first response the server gives, waiting for it to come up rather than sleeping a guessed number of seconds. */
async function fetchWhenServing(url: string, child: { exitCode: number | null }, stderr: () => string): Promise<Response> {
  const deadline = Date.now() + 30_000;
  let lastError = "no attempt made";
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`the server exited with ${child.exitCode} before answering: ${stderr().slice(-2000)}`);
    }
    try {
      const response = await fetch(url);
      // The built server binds the port it was given and exits when it cannot, so a stranger that took the port would
      // answer here while the child died. Checking the child after the response keeps this from reading a page the
      // server under test never served.
      if (child.exitCode !== null) {
        throw new Error(`the server exited with ${child.exitCode} before answering: ${stderr().slice(-2000)}`);
      }
      return response;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`the server never answered ${url}: ${lastError}\n${stderr().slice(-2000)}`);
}

describe("the deploy artifact", () => {
  it("carries what the server imports, not the build toolchain", async () => {
    const app = await installedApp();
    try {
      const built = spawnSync(process.execPath, [path.join(app, "node_modules", "resuxjs", "dist", "bin.js"), "build"], {
        cwd: app,
        encoding: "utf8",
        env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
      });
      expect(built.status, built.stderr.slice(-2000)).toBe(0);

      const copied = path.join(app, ".output", "server", "node_modules");
      expect(existsSync(copied), "the build copied no server dependencies at all").toBe(true);
      const packages = (await readdir(copied)).sort();

      const toolchain = packages.filter((entry) => BUILD_TOOLCHAIN.some((pattern) => pattern.test(entry)));
      expect(toolchain, `the deploy artifact carries the build toolchain: ${toolchain.join(", ")}`).toEqual([]);

      // Not a magic total: a count small enough that a package the server does not import cannot hide in it.
      expect(packages.length, `the deploy artifact carries ${packages.length} packages: ${packages.join(", ")}`).toBeLessThan(20);

      // typescript is the case that proves the rule, because it is the one that shipped for months while the named
      // list above passed. A compiler in a function that never compiles is the exact failure this guard is for.
      expect(packages, "the deploy artifact carries the TypeScript compiler").not.toContain("typescript");

      // And the artifact still runs. This is the served-page check in its smallest honest form: the module the server
      // starts from has to import and build its handler with nothing else on disk.
      const boots = spawnSync(
        process.execPath,
        ["--input-type=module", "-e", "await import('resuxjs/node'); process.stdout.write('ok')"],
        { cwd: path.join(app, ".output", "server"), encoding: "utf8", env: { ...process.env } },
      );
      expect(boots.status, `the pruned artifact could not import its runtime: ${boots.stderr.slice(-2000)}`).toBe(0);
      expect(boots.stdout.trim()).toBe("ok");
    } finally {
      await rm(path.dirname(app), { recursive: true, force: true });
    }
  }, 240_000);

  // The artifact importing its runtime is not the same claim as the artifact serving a page. The prune deletes packages
  // from a function's node_modules, and a package a route needs at request time is exactly the thing that imports
  // cleanly and then fails on the first request - so this starts the built server, asks it for the page and reads the
  // markup back. It is the check that would catch a prune that went one package too far.
  it("serves a page from the pruned artifact", async () => {
    const app = await installedApp();
    const built = spawnSync(process.execPath, [path.join(app, "node_modules", "resuxjs", "dist", "bin.js"), "build"], {
      cwd: app,
      encoding: "utf8",
      env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
    });
    expect(built.status, built.stderr.slice(-2000)).toBe(0);

    const port = await freePort();
    const serverDir = path.join(app, ".output", "server");
    const child = spawn(process.execPath, [path.join(serverDir, "index.mjs")], {
      cwd: serverDir,
      env: {
        ...process.env,
        PORT: String(port),
        NITRO_PORT: String(port),
        NITRO_HOST: "127.0.0.1",
        HOST: "127.0.0.1",
        RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    try {
      const response = await fetchWhenServing(`http://127.0.0.1:${port}/`, child, () => stderr);
      expect(response.status, `the pruned artifact answered ${response.status}`).toBe(200);
      const html = await response.text();
      expect(html).toContain("<html");
      expect(html.toLowerCase()).toContain("resux");
    } finally {
      child.kill("SIGKILL");
      await waitForExit(child);
      await removeWhenFree(path.dirname(app));
    }
  }, 240_000);
});
