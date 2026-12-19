import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { startServer } from "../src/cli.ts";

// --host, --port and --no-security-headers were each held by a rule-level test and nothing more: no test started a
// server and asked it something. These do, against a one-page app compiled in the test, so what the flags promise is
// read from a response rather than from the helper that decides it.

const roots: string[] = [];
const servers: Array<{ close: (callback: () => void) => void }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function buildTinyApp(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-flags-e2e-"));
  roots.push(root);
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "flags-e2e", type: "module" }));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages/index.vue"), `<template><main><h1>flags</h1></main></template>\n`, "utf8");
  await buildProject(root);
  return root;
}

async function serve(
  root: string,
  options: { port: number; securityHeaders: boolean },
): Promise<{ url: string }> {
  vi.spyOn(console, "log").mockImplementation(() => {});
  const server = await startServer({
    appRoot: root,
    outDir: path.join(root, ".resux"),
    port: options.port,
    host: "127.0.0.1",
    open: false,
    https: false,
    dev: false,
    label: "start",
    buildOptions: {},
    securityHeaders: options.securityHeaders,
  });
  servers.push(server);
  return { url: `http://127.0.0.1:${options.port}` };
}

it("binds the host and port it is given and serves the page there", async () => {
  const root = await buildTinyApp();
  const port = 4700 + Math.floor(Math.random() * 200);
  const { url } = await serve(root, { port, securityHeaders: true });

  const response = await fetch(`${url}/`);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain("flags");
});

it("serves the default security headers, and none of them with the flag off", async () => {
  const root = await buildTinyApp();
  const on = await serve(root, { port: 4900 + Math.floor(Math.random() * 40), securityHeaders: true });
  const withHeaders = await fetch(`${on.url}/`);
  expect(withHeaders.headers.get("x-content-type-options")).toBe("nosniff");
  expect(withHeaders.headers.get("x-frame-options")).toBe("SAMEORIGIN");

  const off = await serve(root, { port: 4950 + Math.floor(Math.random() * 40), securityHeaders: false });
  const withoutHeaders = await fetch(`${off.url}/`);
  expect(withoutHeaders.status).toBe(200);
  expect(withoutHeaders.headers.get("x-content-type-options")).toBeNull();
  expect(withoutHeaders.headers.get("x-frame-options")).toBeNull();
});
