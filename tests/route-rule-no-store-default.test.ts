import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The generated nitro.config.ts declares `"/**": noStore` and `"/api/**": noStore`, and the performance module reports
// routePayloadNoStore: true. A production build served by resux start has to honour that: a page or API response that
// can carry a session or a per-user record must not be cacheable by a CDN or proxy in front of it unless the app's own
// route rules ask for caching.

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
  const root = path.join(os.tmpdir(), `resux-no-store-${Date.now()}`);
  await mkdir(path.join(root, "pages", "blog"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "no-store", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "tasks.vue"), "<template><main>tasks</main></template>");
  await writeFile(path.join(root, "pages", "blog", "index.vue"), "<template><main>blog</main></template>");
  await writeFile(
    path.join(root, "server", "api", "tasks.ts"),
    "export default defineEventHandler(() => ({ tasks: [] }));\n",
  );
  // An app that asks for caching keeps it: the default must not override a route rule the user wrote.
  await writeFile(
    path.join(root, "resux.config.ts"),
    'export default defineResuxConfig({ routeRules: { "/blog/**": { cache: { maxAge: 60 } } } });\n',
  );
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

describe("the default cache policy of a production build", () => {
  it("sends no-store on a page response", async () => {
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends no-store on a page that holds per-user content", async () => {
    const response = await fetch(`${origin}/tasks`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends no-store on an API response", async () => {
    const response = await fetch(`${origin}/api/tasks`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps a cache rule the app declares", async () => {
    const response = await fetch(`${origin}/blog`);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
  });
});
