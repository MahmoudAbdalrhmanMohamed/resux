import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

let root: string;
let server: Server;
let origin: string;

beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "resux-self-redirect-"));
  await mkdir(path.join(root, "pages"));
  await mkdir(path.join(root, "middleware"));
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "self-redirect", private: true, type: "module" }));
  for (const name of ["loop", "query", "plain", "away"]) {
    await writeFile(path.join(root, "pages", `${name}.vue`), `<template><main>${name}</main></template>`);
  }
  await writeFile(path.join(root, "middleware", "redirect.global.ts"), `
export default defineResuxRouteMiddleware((to) => {
  if (to.path === "/loop") return navigateTo("loop#section");
  if (to.path === "/query" && !to.query.ready) return navigateTo("?ready=1");
  if (to.path === "/away") return navigateTo("/plain");
  if (to.path === "/plain" && to.query.origin) return navigateTo("https://other.example/plain?origin=1");
});
`);
  await buildProject(root);
  server = createServer(createResuxNodeHandler({ appRoot: root }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  origin = `http://127.0.0.1:${address.port}`;
}, 120000);

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  if (root) await rm(root, { recursive: true, force: true });
});

it("rejects a self-redirect for documents and route payloads without serving the page", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    const document = await fetch(`${origin}/loop`, { redirect: "manual", headers: { accept: "text/html" } });
    const route = await fetch(`${origin}/__resux/route?path=/loop`, { redirect: "manual" });
    expect(document.status).toBe(508);
    expect(document.headers.get("location")).toBeNull();
    const documentBody = await document.text();
    // The document answer is the framework's own error page now, carrying the reason phrase; the route payload stays
    // JSON, asserted below.
    expect(document.headers.get("content-type")).toContain("text/html");
    expect(documentBody).toContain("Loop Detected");
    expect(route.status).toBe(508);
    expect(route.headers.get("cache-control")).toBe("no-store");
    expect(await route.json()).toEqual({ error: "Route middleware redirected to the same URL. Change the middleware redirect target." });
    const warnings = warn.mock.calls.filter(([message]) => String(message).includes("redirected to the same URL"));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.[0]).toContain("/loop");
  } finally {
    warn.mockRestore();
  }
});

it("still honors redirects to a different query or page", async () => {
  for (const [from, to] of [["/query", "?ready=1"], ["/away", "/plain"], ["/plain?origin=1", "https://other.example/plain?origin=1"]]) {
    const response = await fetch(`${origin}${from}`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(to);
    await response.text();
  }
  const target = await fetch(`${origin}/query?ready=1`);
  expect(target.status).toBe(200);
  expect(await target.text()).toContain("<main>query</main>");
});
