import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

interface RunningServer {
  origin: string;
  close(): Promise<void>;
}

const activeServers: RunningServer[] = [];

afterAll(async () => {
  await Promise.all(activeServers.map((server) => server.close()));
});

// A global route middleware is consulted for a page navigation that matches a page. A path that matches no page
// answers 404 without reaching it, which is what the docs now say and what this test pins: running middleware in
// front of every typo'd URL would put arbitrary work there, and a legacy redirect belongs in route rules or server
// middleware instead. Both halves are asserted so the test cannot pass by making middleware skip everything.
describe("a path that matches no page", () => {
  it("answers 404 without running global route middleware, and a matched path still redirects", async () => {
    const root = path.join(os.tmpdir(), `resux-unmatched-middleware-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "middleware"), { recursive: true });
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>");
    await writeFile(path.join(root, "pages", "shop.vue"), "<template><main>Shop</main></template>");
    await writeFile(path.join(root, "pages", "legacy.vue"), "<template><main>Legacy</main></template>");
    await writeFile(
      path.join(root, "middleware", "legacy.global.ts"),
      `export default defineResuxRouteMiddleware((to) => {
  globalThis.__RESUX_UNMATCHED_MW_RUNS__ = (globalThis.__RESUX_UNMATCHED_MW_RUNS__ ?? 0) + 1
  if (to.path === "/legacy") {
    return { redirect: "/shop" }
  }
  if (to.path.startsWith("/products/")) {
    return { redirect: "/shop" }
  }
})`
    );

    await buildProject(root);
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const server = await startServer((request, response) => {
      nodeHandler(request, response);
    });
    activeServers.push(server);

    const counter = globalThis as { __RESUX_UNMATCHED_MW_RUNS__?: number };
    counter.__RESUX_UNMATCHED_MW_RUNS__ = 0;

    // The middleware would redirect this path if it ran, so a redirect here would be the bug.
    const unmatched = await fetch(`${server.origin}/products/giza-vase`, { redirect: "manual", headers: { accept: "text/html" } });
    expect(unmatched.status).toBe(404);
    expect(unmatched.headers.get("content-type")).toContain("text/html");
    expect(await unmatched.text()).toContain("Not Found");
    expect(counter.__RESUX_UNMATCHED_MW_RUNS__).toBe(0);

    // The same middleware, on a page that exists: it runs, and its redirect is honoured.
    const matchedRedirect = await fetch(`${server.origin}/legacy`, { redirect: "manual" });
    expect(matchedRedirect.status).toBe(302);
    expect(matchedRedirect.headers.get("location")).toBe("/shop");
    expect(counter.__RESUX_UNMATCHED_MW_RUNS__).toBe(1);

    // And a matched path with nothing to redirect still renders through it.
    const matched = await fetch(`${server.origin}/shop`, { redirect: "manual" });
    expect(matched.status).toBe(200);
    expect(await matched.text()).toContain("<main>Shop</main>");
    expect(counter.__RESUX_UNMATCHED_MW_RUNS__).toBe(2);
  }, 30_000);
});

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<RunningServer> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to resolve test server address.");
  }

  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      })
  };
}
