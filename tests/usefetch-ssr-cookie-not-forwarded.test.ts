import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// This pins a known gap that awaits the user's decision. It is NOT intended behaviour and not a promise that the
// framework will keep it. Current behaviour: a page's useFetch("/api/...") during SSR does not carry the visitor's
// cookie to the API handler. The handler reads the cookie fine when the browser calls it directly, so a page that
// wants a visitor-specific value in its first paint has to read it with useRequestHeaders(). If forwarding is ever
// added on purpose, this test changes with it; until then it keeps the gap from moving silently.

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

describe("useFetch during SSR and the visitor's cookie", () => {
  it("does not forward the cookie to the API handler, while a direct call does carry it", async () => {
    const root = path.join(os.tmpdir(), `resux-usefetch-cookie-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "server", "api"), { recursive: true });
    await writeFile(
      path.join(root, "server", "api", "cart.get.ts"),
      `export default defineEventHandler((event) => {
  const header = String(event.node.req.headers.cookie || "")
  const match = header.match(/nun-cart=([^;]+)/)
  return { cart: match ? match[1] : "" }
})`,
    );
    await writeFile(
      path.join(root, "pages", "page.vue"),
      `<script setup>
const res = await useFetch("/api/cart")
const cart = res.data.value?.cart || "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
    );
    await buildProject(root);
    const handler = createResuxNodeHandler({ appRoot: root });
    const origin = await start((request, response) => {
      handler(request, response);
    });
    const headers = { cookie: "nun-cart=abc123" };

    const direct = await (await fetch(`${origin}/api/cart`, { headers })).json() as { cart: string };
    expect(direct.cart).toBe("abc123");

    const page = await (await fetch(`${origin}/page`, { headers })).text();
    expect(page).toContain(">none<");
    expect(page).not.toContain("abc123");
  }, 120000);
});
