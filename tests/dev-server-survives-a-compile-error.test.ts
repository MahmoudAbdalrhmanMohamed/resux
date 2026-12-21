import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { startServer } from "../src/cli.ts";

// A compile error in one file used to end `resux dev` before it listened: every route answered "connection refused"
// and the reason was only in the terminal. The server now starts with the compiler's message and serves it on every
// route until a rebuild succeeds. This starts the real server the way the dev command does and asks it for a page.

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildTinyApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-dev-error-e2e-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "dev-error-e2e", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages/index.vue"), `<template><main><h1>alive</h1></main></template>\n`, "utf8");
  await buildProject(root);
  return root;
}

it("serves the compile error instead of refusing, and recovers when the build succeeds again", async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const root = await buildTinyApp();
  const outDir = path.join(root, ".resux");
  const port = 4600 + Math.floor(Math.random() * 200);
  const message = 'ResuxCompileError: Handler "submit" captures "Error", which is not resumable in Resux. '
    + `(${path.join(root, "pages/contact.vue")}:14:1)`;
  const devBuildState: { error?: string } = { error: message };

  const server = await startServer({
    appRoot: root,
    outDir,
    port,
    host: "127.0.0.1",
    open: false,
    https: false,
    dev: true,
    label: "dev",
    buildOptions: {},
    securityHeaders: true,
    devBuildState,
  });

  try {
    const failing = await fetch(`http://127.0.0.1:${port}/`);
    expect(failing.status).toBe(500);
    const body = await failing.text();
    expect(body).toContain("The build failed");
    expect(body).toContain("captures &quot;Error&quot;");
    expect(body).toMatch(/pages[\\/]contact\.vue:14:1/);

    // Clearing the state is what a successful rebuild does, and the error page must stop being served when it does.
    // What the route answers afterwards depends on the rest of a dev startup this harness does not run; the recovery
    // path itself is covered end to end against a real `resux dev` on the failing page and its fixed copy.
    devBuildState.error = undefined;
    const after = await fetch(`http://127.0.0.1:${port}/`);
    expect(await after.text()).not.toContain("The build failed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
