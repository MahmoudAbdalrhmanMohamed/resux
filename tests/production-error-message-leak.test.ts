import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// guide/app-shell-errors.md: "Unhandled errors produce development diagnostics and a safer production response."
// A production error page must not print the message an unhandled error carried: a thrown sentence can hold a secret,
// an internal path or a dependency's internals. The message is kept only behind an explicit development or debug
// switch, and a request that asked for JSON gets a JSON error body rather than the HTML error page.

const SECRET = "db password is hunter2";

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
  const root = path.join(os.tmpdir(), `resux-error-leak-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "error-leak", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>");
  await writeFile(
    path.join(root, "pages", "boom.vue"),
    `<script setup lang="ts">\nthrow new Error("${SECRET} from a page");\n</script>\n<template><main>boom</main></template>`,
  );
  await writeFile(
    path.join(root, "error.vue"),
    `<script setup lang="ts">\nconst props = defineProps<{ error: { statusCode: number; statusMessage: string; message: string } }>();\n</script>\n<template><main><p>{{ props.error.statusCode }}</p><h1>{{ props.error.statusMessage }}</h1><p>{{ props.error.message }}</p></main></template>`,
  );
  await writeFile(path.join(root, "pages", "mw-boom.vue"), "<template><main>should not render</main></template>");
  // showError takes a string, which carries no status, so it lands on 500 like any other server error. The app wrote
  // that text for the visitor and still does not get to show it: a 5xx message is withheld whatever raised it, and an
  // app that wants the visitor to read its message gives it a 4xx status instead.
  await writeFile(
    path.join(root, "pages", "showstring.vue"),
    `<script setup lang="ts">\nshowError("Maintenance until nine");\n</script>\n<template><main>showstring</main></template>`,
  );
  await writeFile(
    path.join(root, "middleware", "explode.global.ts"),
    `export default defineResuxRouteMiddleware((to) => {\n  if (to.path === "/mw-boom") {\n    throw new Error("route middleware exploded with a secret path /srv/private");\n  }\n});\n`,
  );
  await writeFile(
    path.join(root, "server", "api", "secret.get.ts"),
    `export default defineEventHandler(() => { throw new Error("${SECRET}"); });\n`,
  );
  await writeFile(
    path.join(root, "server", "api", "reported.get.ts"),
    `import { createError } from "resuxjs/runtime";\nexport default defineEventHandler(() => { throw createError({ statusCode: 404, statusMessage: "Product not found", message: "No product 9" }); });\n`,
  );
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

describe("an unhandled error in production", () => {
  it("keeps the thrown message off the error page and names the status instead", async () => {
    const response = await fetch(`${origin}/api/secret`);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("Internal Server Error");
    expect(html).not.toContain("hunter2");
  });

  it("keeps the thrown message off the error page for a page route too", async () => {
    const response = await fetch(`${origin}/boom`);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("Internal Server Error");
    expect(html).not.toContain("hunter2");
  });

  it("withholds a message the app passed to showError as a string", async () => {
    const response = await fetch(`${origin}/showstring`);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("Internal Server Error");
    expect(html).not.toContain("Maintenance until nine");
  });

  it("keeps the thrown message off the error page when route middleware throws", async () => {
    const response = await fetch(`${origin}/mw-boom`);
    expect(response.status).toBe(500);
    const html = await response.text();
    expect(html).toContain("Internal Server Error");
    expect(html).not.toContain("/srv/private");
  });

  it("answers a JSON request with a JSON error body instead of the HTML error page", async () => {
    const response = await fetch(`${origin}/api/secret`, { headers: { accept: "application/json" } });
    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("application/json");
    const text = await response.text();
    expect(text).not.toContain("hunter2");
    expect(JSON.parse(text)).toEqual({ statusCode: 500, statusMessage: "Internal Server Error" });
  });

  it("still carries a deliberate statusMessage and message from createError", async () => {
    const response = await fetch(`${origin}/api/reported`);
    expect(response.status).toBe(404);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({
      statusCode: 404,
      statusMessage: "Product not found",
      message: "No product 9",
    });
  });

  it("shows the real message when the debug switch is on", async () => {
    process.env.RESUX_DEBUG_ERRORS = "1";
    try {
      const response = await fetch(`${origin}/api/secret`);
      expect(response.status).toBe(500);
      expect(await response.text()).toContain("hunter2");
    } finally {
      delete process.env.RESUX_DEBUG_ERRORS;
    }
  });
});
