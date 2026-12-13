import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// /tasks/%ff answered 500 (the matcher threw on invalid UTF-8), and /tasks/%00, /tasks/%0a, /tasks/1%00 reached a page
// as a route param. A path the server cannot read is a bad request: 400, before routing.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

let port = 0;

function get(rawPath: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: rawPath, method: "GET" }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-path-validation-${Date.now()}`);
  await mkdir(path.join(root, "pages", "tasks"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "paths", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "tasks", "[id].vue"), "<template><main>task</main></template>");
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    handler(request, response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;
}, 120000);

describe("a request path the server cannot read", () => {
  it("rejects malformed encoding and decoded control characters with the same 400 response", async () => {
    const malformed = ["/tasks/%ff", "/tasks/%", "/tasks/%zz", "/tasks/%00", "/tasks/%0a", "/tasks/1%00", "/tasks/a%0d%0ab"];
    const responses = await Promise.all(malformed.map(get));
    expect(responses).toEqual(malformed.map(() => ({ status: 400, body: "Bad Request" })));
  });

  it("still serves readable paths, including an encoded slash and non-ASCII text", async () => {
    expect((await get("/tasks/1")).status).toBe(200);
    expect((await get("/tasks/a%2Fb")).status).toBe(200);
    expect((await get("/tasks/%D8%B3%D9%84%D8%A7%D9%85")).status).toBe(200);
    expect((await get("/tasks/a%20b")).status).toBe(200);
  });
});
