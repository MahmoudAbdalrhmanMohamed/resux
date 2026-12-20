import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { startServer } from "../src/cli.ts";

// `--open` is a convenience on a real server, and the failure it used to cause was a real server dying: the banner
// printed, then the missing opener's ENOENT ended the process. This starts the server the flag belongs to, with a PATH
// that holds no opener, and asks it for a page - the answer proves the server survived, not just that a handler was
// attached to a child process.

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildTinyApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-open-e2e-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "open-e2e", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "pages/index.vue"),
    `<template><main><h1>opened</h1></main></template>\n`,
    "utf8",
  );
  await buildProject(root);
  return root;
}

it("serves a page with --open when the machine has no browser opener", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  const root = await buildTinyApp();
  const outDir = path.join(root, ".resux");
  const port = 4400 + Math.floor(Math.random() * 200);

  const originalPath = process.env.PATH;
  process.env.PATH = "/nonexistent-resux-test-bin";
  const server = await startServer({
    appRoot: root,
    outDir,
    port,
    host: "127.0.0.1",
    open: true,
    https: false,
    dev: false,
    label: "start",
    buildOptions: {},
    securityHeaders: true,
  }).finally(() => {
    process.env.PATH = originalPath;
  });

  try {
    const response = await fetch(`http://127.0.0.1:${port}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("opened");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
