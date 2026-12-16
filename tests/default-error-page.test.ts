import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A freshly scaffolded app has no error.vue, so its 404, its 500 and a middleware abort all came back as one unstyled
// line of text on white - the first thing a stranger meets when they mistype a URL. The framework now answers with its
// own page: self-contained, with the status, the reason phrase and a way back.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function startServer(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

let origin = "";

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-default-error-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "default-error", private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxPage /></template>");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "blocked.vue"), "<template><main>blocked</main></template>");
  await writeFile(
    path.join(root, "pages", "boom.vue"),
    `<script setup lang="ts">\nthrow new Error("connection string postgres://user:secret@db/internal");\n</script>\n<template><main>boom</main></template>`,
  );
  await writeFile(
    path.join(root, "middleware", "guard.global.ts"),
    `export default defineResuxRouteMiddleware((to) => {\n  if (to.path === "/blocked") {\n    return abortNavigation("No access to this page", { statusCode: 403 });\n  }\n});\n`,
  );
  await buildProject(root);
  origin = await startServer(createResuxNodeHandler({ appRoot: root }));
}, 120_000);

describe("an app with no error.vue", () => {
  it("answers a missing route with the framework's page, not a line of text", async () => {
    const response = await fetch(`${origin}/no-such-page`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("404");
    expect(html).toContain("Not Found");
    // A way back is the point: the old body had none.
    expect(html).toContain('href="/"');
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/<(?:img|link)\b/i);
  });

  it("shows a 4xx abort's message on that page", async () => {
    const response = await fetch(`${origin}/blocked`);
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("403");
    expect(html).toContain("No access to this page");
    expect(html).toContain('href="/"');
  });

  it("withholds a 5xx message and shows the reason phrase instead", async () => {
    const response = await fetch(`${origin}/boom`);
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("500");
    expect(html).toContain("Internal Server Error");
    expect(html).not.toContain("postgres://user:secret@db/internal");
    expect(html).toContain('href="/"');
  });

  it("still serves the page that exists", async () => {
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("home");
  });
});
