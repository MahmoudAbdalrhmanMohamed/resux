import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A page rendered on the server is one request from the visitor, so the same-origin /api routes it calls are the
// visitor's request too. Before this, useFetch("/api/cart") during SSR reached the handler with no cookie and the
// first paint was anonymous, while the browser's own call to the same route carried the session fine.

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

async function buildApp(options: { pageScript: string }) {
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
  await writeFile(path.join(root, "pages", "page.vue"), options.pageScript);
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  return start((request, response) => {
    handler(request, response);
  });
}

describe("useFetch during SSR and the visitor's cookie", () => {
  it("forwards the visitor's cookie to a same-origin /api handler", async () => {
    const origin = await buildApp({
      pageScript: `<script setup>
const res = await useFetch("/api/cart")
const cart = res.data.value?.cart || "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
    });

    const page = await (await fetch(`${origin}/page`, { headers: { cookie: "nun-cart=abc123" } })).text();

    expect(page).toContain("abc123");
    expect(page).not.toContain(">none<");
  }, 120000);

  it("keeps the caller's own cookie header when one is given", async () => {
    const origin = await buildApp({
      pageScript: `<script setup>
const res = await useFetch("/api/cart", { headers: { cookie: "nun-cart=explicit" } })
const cart = res.data.value?.cart || "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
    });

    const page = await (await fetch(`${origin}/page`, { headers: { cookie: "nun-cart=abc123" } })).text();

    expect(page).toContain("explicit");
    expect(page).not.toContain("abc123");
  }, 120000);

  // A page that composes its API base from the request host calls an absolute URL, and that call is the same
  // request as the relative one: same origin, same visitor, same session.
  it("forwards the visitor's cookie to an absolute URL on this page's own origin", async () => {
    const origin = await buildApp({
      pageScript: `<script setup>
const headers = useRequestHeaders(["host"])
const base = "http://" + (headers.host || "localhost")
const res = await useFetch(base + "/api/cart")
const cart = res.data.value?.cart || "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
    });

    const page = await (await fetch(`${origin}/page`, { headers: { cookie: "nun-cart=abc123" } })).text();

    expect(page).toContain("abc123");
    expect(page).not.toContain(">none<");
  }, 120000);

  it("does not forward the cookie to another origin", async () => {
    const seen: string[] = [];
    const elsewhere = await start((request, response) => {
      seen.push(String(request.headers.cookie || ""));
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ cart: "external" }));
    });
    const origin = await buildApp({
      pageScript: `<script setup>
const res = await useFetch("${elsewhere}/api/cart")
const cart = res.data.value?.cart || "none"
</script>
<template><main><p id="cart">{{ cart }}</p></main></template>`,
    });

    const page = await (await fetch(`${origin}/page`, { headers: { cookie: "nun-cart=abc123" } })).text();

    expect(page).toContain("external");
    expect(seen).toEqual([""]);
  }, 120000);
});
