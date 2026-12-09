import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// useRequestHeaders() reads the request behind the render. A client navigation is not a render without a request:
// the router asks the server for /__resux/route?path=..., and the server renders the page for that request, with
// the visitor's cookie on it. These cases run a real built app through the node handler and assert on what the
// first load and the route-payload request each serve. That the browser sends the cookie on the router's fetch
// rests on fetch's same-origin credentials default; these cases send the cookie by hand and do not test the browser.

const servers: Array<{ close(): Promise<void> }> = [];
afterAll(async () => {
  await Promise.all(servers.map((server) => server.close()));
});

async function start(handler: (request: IncomingMessage, response: ServerResponse) => void) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unable to resolve test server address.");
  servers.push({
    close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))),
  });
  return `http://127.0.0.1:${address.port}`;
}

async function buildApp() {
  const root = path.join(os.tmpdir(), `resux-request-headers-nav-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(
    path.join(root, "pages", "cart.vue"),
    `<script setup>
const headers = useRequestHeaders(["cookie"])
const match = (headers.cookie || "").match(/nun-cart=([^;]+)/)
const cart = match ? match[1] : "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
  );
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main><a href="/cart">Cart</a></main></template>`);
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  return start((request, response) => {
    handler(request, response);
  });
}

describe("useRequestHeaders on first load and on a client navigation", () => {
  it("reads the cookie on a first load", async () => {
    const origin = await buildApp();
    const withCookie = await (await fetch(`${origin}/cart`, { headers: { cookie: "nun-cart=abc123" } })).text();
    expect(withCookie).toContain(">abc123<");
    const without = await (await fetch(`${origin}/cart`)).text();
    expect(without).toContain(">none<");
  }, 120000);

  it("reads the cookie in the route payload a client navigation asks for", async () => {
    const origin = await buildApp();
    const url = `${origin}/__resux/route?path=${encodeURIComponent("/cart")}`;
    const withCookie = await (await fetch(url, { headers: { accept: "application/json", cookie: "nun-cart=abc123" } })).json() as { html: string };
    expect(withCookie.html).toContain(">abc123<");
    const without = await (await fetch(url, { headers: { accept: "application/json" } })).json() as { html: string };
    expect(without.html).toContain(">none<");
  }, 120000);
});
