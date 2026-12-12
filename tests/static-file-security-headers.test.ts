import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// `--no-security-headers` turned the default headers off for pages, but a file served from public/ always carried
// x-content-type-options: nosniff. The switch now covers static files too, and the default is unchanged.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

async function listen(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  return `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

let withHeaders = "";
let withoutHeaders = "";

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-static-headers-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "public"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "static-headers", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "public", "note.txt"), "hello");
  await buildProject(root);
  const on = createResuxNodeHandler({ appRoot: root });
  const off = createResuxNodeHandler({ appRoot: root, securityHeaders: false });
  withHeaders = await listen((request, response) => on(request, response));
  withoutHeaders = await listen((request, response) => off(request, response));
}, 120000);

describe("security headers on a static file", () => {
  it("keeps nosniff by default", async () => {
    const response = await fetch(`${withHeaders}/note.txt`);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("sends no security header when they are switched off, for the page and the file", async () => {
    const file = await fetch(`${withoutHeaders}/note.txt`);
    expect(file.status).toBe(200);
    expect(file.headers.get("x-content-type-options")).toBeNull();
    const page = await fetch(`${withoutHeaders}/`);
    expect(page.headers.get("x-content-type-options")).toBeNull();
  });
});
