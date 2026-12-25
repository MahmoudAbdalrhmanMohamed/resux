import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { cp, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A Vercel function used to serve the island placeholder instead of island markup: the artifact carried the island's
// server module as an uncompiled stub that imported the app's `.vue` source, which is not in the function, so the
// runtime fell back to the client-only path and answered 200 with a page that had a hole in it. The build shipped the
// compiled SSR bundle (#992) and the island renders. This pins both outcomes, because the fallback is a real path too:
// an island that genuinely cannot render on the server must still answer with the placeholder and say why.

const repoRoot = path.resolve(import.meta.dirname, "..");
const SECRET = "resux-vercel-island-verification-secret-0123456789";

/** Waits for a killed child to be gone, so the removal that follows is not racing the process that held the files. */
function waitForExit(child: { exitCode: number | null; signalCode: string | null; once: (event: "exit", listener: () => void) => unknown; kill: (signal?: NodeJS.Signals) => boolean }): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill("SIGKILL");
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

async function installedApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-vercel-island-"));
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
    await symlink(path.join(repoRoot, "node_modules", entry), path.join(app, "node_modules", entry), "junction");
  }
  return app;
}

async function writeAppFiles(app: string): Promise<void> {
  const write = async (relative: string, body: string): Promise<void> => {
    const file = path.join(app, relative);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, body, "utf8");
  };
  await write("resux.config.ts", 'export default defineResuxConfig({ deploy: { target: "vercel" } })\n');
  await write(
    "islands/vue/CounterIsland.vue",
    '<script setup lang="ts">\nconst props = defineProps<{ label?: string }>();\nconst n = 3;\n</script>\n\n'
    + '<template><b class="count">{{ props.label }}:{{ n }}</b></template>\n',
  );
  await write(
    "islands/vue/ThrowIsland.vue",
    '<script setup lang="ts">\nthrow new Error("island setup boom");\n</script>\n\n<template><b>never</b></template>\n',
  );
  // The documented prop form: `:props` is the concise form of `rx-bind:props`. A per-prop binding is not the island
  // prop path, which is what made an earlier probe read `data-rx-vue-props="{}"` on a working build.
  await write("pages/probe-island.vue", '<template><main><VueIsland name="CounterIsland" :props="{ label: \'probe\' }" /></main></template>\n');
  await write("pages/probe-throw.vue", '<template><main><VueIsland name="ThrowIsland" /></main></template>\n');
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

describe("a Vercel function and a server-rendered island", () => {
  it("serves island markup, and still falls back for an island that cannot render", async () => {
    const app = await installedApp();
    await writeAppFiles(app);
    try {
      const built = spawnSync(process.execPath, [path.join(app, "node_modules", "resuxjs", "dist", "bin.js"), "build"], {
        cwd: app,
        encoding: "utf8",
        env: { ...process.env, RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
      });
      expect(built.status, built.stderr.slice(-2000)).toBe(0);

      const functionRoot = path.join(app, ".vercel", "output", "functions", "[...].func");
      // The function exports its handler and never listens: this is the launcher Vercel's node runtime provides.
      const launcher = path.join(app, "launch.mjs");
      await writeFile(
        launcher,
        'import http from "node:http";\n'
        + 'import { pathToFileURL } from "node:url";\n'
        + `const handler = (await import(pathToFileURL(${JSON.stringify(path.join(functionRoot, "index.mjs"))}).href)).default;\n`
        + "http.createServer((req, res) => handler(req, res)).listen(Number(process.env.PORT), \"127.0.0.1\", () => console.log(\"ready\"));\n",
        "utf8",
      );

      const port = await freePort();
      const child = spawn(process.execPath, [launcher], {
        cwd: functionRoot,
        env: { ...process.env, PORT: String(port), RESUX_HALAL_REPORT_SIGNING_SECRET: SECRET },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let log = "";
      child.stdout.on("data", (chunk: Buffer) => { log += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { log += chunk.toString(); });
      const base = `http://127.0.0.1:${port}`;
      const waitForServer = async (): Promise<void> => {
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline) {
          try {
            await fetch(`${base}/`);
            return;
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
        }
        throw new Error(`the function never answered:\n${log.slice(-2000)}`);
      };
      try {
        await waitForServer();

        const rendered = await fetch(`${base}/probe-island`);
        const renderedHtml = await rendered.text();
        expect(rendered.status, renderedHtml.slice(0, 300)).toBe(200);
        expect(renderedHtml, "the island was not server rendered").toContain("data-rx-vue-ssr");
        expect(renderedHtml).toContain("data-rx-vue-props=\"{&quot;label&quot;:&quot;probe&quot;}\"");
        expect(renderedHtml).toContain('<b class="count">probe:3</b>');

        const fallen = await fetch(`${base}/probe-throw`);
        const fallenHtml = await fallen.text();
        expect(fallen.status).toBe(200);
        expect(fallenHtml, "an island that cannot render must not claim server markup").not.toContain("data-rx-vue-ssr");
        expect(fallenHtml).toContain('data-rx-vue-island="ThrowIsland"');
        expect(log, "the fallback has to say why").toContain("could not be rendered on the server and is served client-only");
      } finally {
        // Killed and then removed behind a 200 ms sleep, the removal is a guess about how long the OS takes to let go
        // of the child's files. Windows keeps the function's tree busy until the process has actually exited - its
        // mapped module holds the directory - so the removal raced it and the answer was `EBUSY: resource busy or
        // locked`. Linux unlinks whether the process is alive or not, which is why only that runner would have seen
        // it. Wait for the exit, then retry the removal while the OS still says the tree is in use.
        await waitForExit(child);
      }
    } finally {
      await removeWhenFree(path.dirname(app));
    }
  }, 240_000);
});
