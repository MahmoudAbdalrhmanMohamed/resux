import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A page route answered every method: POST / returned 200 with the page HTML, so a form post to a path with no server
// handler looked accepted. A page render is a read, so anything else is 405 with an Allow header.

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
  const root = path.join(os.tmpdir(), `resux-page-405-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "page-405", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(
    path.join(root, "server", "api", "submit.post.ts"),
    "export default defineEventHandler(() => ({ ok: true }));\n",
  );
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

describe("a page route", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])("returns 405 for %s on a page, and 404 on a missing path", async (method) => {
    const page = await fetch(`${origin}/`, { method });
    expect(page.status).toBe(405);
    expect(page.headers.get("allow")).toBe("GET, HEAD, OPTIONS");
    expect(await page.text()).not.toContain("<main>");

    const missing = await fetch(`${origin}/missing`, { method });
    expect(missing.status).toBe(404);
    expect(missing.headers.get("allow")).toBeNull();
  });

  it("still renders for GET and HEAD", async () => {
    const get = await fetch(`${origin}/`);
    expect(get.status).toBe(200);
    expect(await get.text()).toContain("home");
    const head = await fetch(`${origin}/`, { method: "HEAD" });
    expect(head.status).toBe(200);
  });

  it("leaves a POST handler that exists alone", async () => {
    const response = await fetch(`${origin}/api/submit`, { method: "POST" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});
