import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { cp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A route middleware that returned false answered 403 with an 18-byte text/plain "Navigation aborted" and nothing else:
// no layout, no error.vue. A 404 and a 500 both render the app's error page, so a refused navigation has to as well.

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
let defaultOrigin = "";

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-mw-abort-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "mw-abort", private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "blocked.vue"), "<template><main>blocked</main></template>");
  for (const name of ["unauthorized", "teapot"]) {
    await writeFile(path.join(root, "pages", `${name}.vue`), `<template><main>${name}</main></template>`);
  }
  await writeFile(
    path.join(root, "middleware", "guard.global.ts"),
    `export default defineResuxRouteMiddleware((to) => {\n  if (to.path === "/blocked") {\n    return false;\n  }\n  if (to.path === "/unauthorized") {\n    return abortNavigation(undefined, { statusCode: 401 });\n  }\n  if (to.path === "/teapot") {\n    return abortNavigation(undefined, { statusCode: 418 });\n  }\n});\n`,
  );
  await buildProject(root);
  defaultOrigin = await startServer(createResuxNodeHandler({ appRoot: root }));
  const customRoot = `${root}-custom`;
  await cp(root, customRoot, { recursive: true, filter: (source) => path.basename(source) !== ".resux" });
  await writeFile(
    path.join(customRoot, "error.vue"),
    `<script setup lang="ts">\nconst props = defineProps<{ error: { statusCode: number; statusMessage: string; message: string } }>();\n</script>\n<template><main class="app-error"><strong>Access restricted by this app</strong><h1>{{ props.error.statusCode }} {{ props.error.statusMessage }}</h1><p>{{ props.error.message }}</p></main></template>`,
  );
  await buildProject(customRoot);
  origin = await startServer(createResuxNodeHandler({ appRoot: customRoot }));
}, 120000);

describe("a route middleware that refuses navigation", () => {
  it("falls back to the framework's own page when the app has no error page", async () => {
    const response = await fetch(`${defaultOrigin}/blocked`, { headers: { accept: "text/html" } });
    expect(response.status).toBe(403);
    // Not a bare line of text: an app with no error.vue still gets a page, the same one a 404 gets.
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("403");
    expect(html).toContain("Forbidden");
    expect(html).toContain('href="/"');
  });

  it("names the status an abort carries when it carries no message", async () => {
    // An abort with a status and no message is the common case: abortNavigation(undefined, { statusCode: 401 }). The
    // page has to say Unauthorized, not a fixed "Navigation aborted" that tells the visitor nothing about why.
    for (const [route, status, reason] of [["/unauthorized", 401, "Unauthorized"], ["/teapot", 418, "Request Error"]] as const) {
      const response = await fetch(`${defaultOrigin}${route}`, { headers: { accept: "text/html" } });
      expect(response.status).toBe(status);
      const html = await response.text();
      expect(html).toContain(String(status));
      expect(html).toContain(reason);
      expect(html).not.toContain("Navigation aborted");

      // The same default reaches a client that asked for JSON, and there it is the message itself. Asserting the exact
      // words is what makes this pin the default rather than just the absence of one string: a different fixed message
      // would satisfy the negative half above and fail here.
      const json = await fetch(`${defaultOrigin}${route}`, { headers: { accept: "application/json" } });
      expect(json.status).toBe(status);
      const body = (await json.json()) as { statusCode: number; statusMessage: string; message?: string };
      expect(body.statusCode).toBe(status);
      expect(body.statusMessage).toBe(reason);
      expect(body.message).toBe(reason);
    }
  });

  it("renders the app's error page instead of a bare text body", async () => {
    const response = await fetch(`${origin}/blocked`);
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("app-error");
    expect(html).toContain("403");
    expect(html).toContain("Access restricted by this app");
    expect(html).not.toContain("Navigation aborted");
  });

  it("still serves a page the middleware allows", async () => {
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("home");
  });
});
