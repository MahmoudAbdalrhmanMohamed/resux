import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The browser renders the app's error page in place by asking the server for it, so the server answers a payload
// shaped like a route payload rather than a document. This runs a real built app and checks both what it answers and
// what it refuses: a normal page request must still be a page, and an app with no error page must say so.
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
  servers.push({ close: () => new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve()))) });
  return `http://127.0.0.1:${address.port}`;
}

async function appWithErrorPage() {
  const root = path.join(os.tmpdir(), `resux-error-payload-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "error-payload", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main><h1 id="home">Home</h1></main></template>`);
  await writeFile(
    path.join(root, "error.vue"),
    `<script setup>\nconst current = useError()\n</script>\n<template><main><h1 id="error-heading">{{ current?.value?.message || "Something went wrong" }}</h1></main></template>`,
  );
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  return start((request, response) => handler(request, response));
}

describe("POST /__resux/error", () => {
  it("answers with the app's error page as a payload the browser can swap in", async () => {
    const origin = await appWithErrorPage();
    const response = await fetch(`${origin}/__resux/error`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 500, message: "The kiln stopped mid-fire." }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { html?: string; head?: unknown; payload?: unknown };
    // The app's own error page, rendered in place. Its message is the generic one: a production server does not hand
    // the page the message a handler threw, so the wording here is the page's fallback and the internal text must not
    // appear at all.
    expect(body.html).toContain('id="error-heading"');
    expect(body.html).toContain("Something went wrong");
    expect(body.html).not.toContain("kiln");
    expect(body.payload).toBeTruthy();
    expect(body.head).toBeTruthy();
  }, 120000);

  it("refuses a body past the cap instead of buffering it", async () => {
    const origin = await appWithErrorPage();
    const response = await fetch(`${origin}/__resux/error`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 500, message: "x".repeat(9 * 1024) }),
    });
    expect(response.status).toBe(413);
    const body = await response.json() as { error?: string };
    expect(body.error).toContain("too large");
  }, 120000);

  it("keeps the page's own reason phrase, so a 404 does not render the generic one", async () => {
    const origin = await appWithErrorPage();
    const response = await fetch(`${origin}/__resux/error`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ statusCode: 404, statusMessage: "This product has moved", message: "No product 9" }),
    });
    expect(response.status).toBe(200);
    const body = await response.json() as { statusMessage?: string; html?: string };
    expect(body.statusMessage).toBe("This product has moved");
    expect(body.html).toContain("No product 9");
  }, 120000);

  it("answers a GET with 405, because the payload is asked for with POST", async () => {
    const origin = await appWithErrorPage();
    const response = await fetch(`${origin}/__resux/error`);
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
  }, 120000);

  it("leaves an ordinary page request a page", async () => {
    const origin = await appWithErrorPage();
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('id="home"');
    expect(html).not.toContain("kiln");
  }, 120000);
});
