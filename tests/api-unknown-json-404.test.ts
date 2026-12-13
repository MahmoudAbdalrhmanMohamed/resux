import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A $fetch to a typo'd endpoint ("/api/tsks") answered the site's HTML 404 page, so the caller got HTML where it
// expected JSON and reported a generic parse failure instead of "not found". A path under the API surface is a JSON
// endpoint whether or not the handler exists, so its 404 is JSON. A page route keeps the HTML error page.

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
  const root = path.join(os.tmpdir(), `resux-api-404-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "api-404", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(
    path.join(root, "error.vue"),
    `<script setup lang="ts">\nconst props = defineProps<{ error: { statusCode: number; statusMessage: string; message: string } }>();\n</script>\n<template><main><h1>{{ props.error.statusMessage }}</h1></main></template>`,
  );
  await writeFile(path.join(root, "server", "api", "tasks.ts"), "export default defineEventHandler(() => ({ tasks: [] }));\n");
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

describe("an unknown API path", () => {
  it("answers a plain fetch with a JSON 404", async () => {
    const response = await fetch(`${origin}/api/tsks`);
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("application/json");
    // The wording of the message belongs to the server, so this pins the status pair and that a message is there at
    // all: an API client that gets a 404 with nothing to show a user has not been helped.
    const body = (await response.json()) as { statusCode: number; statusMessage: string; message?: unknown };
    expect(body).toMatchObject({ statusCode: 404, statusMessage: "Not Found" });
    expect(typeof body.message).toBe("string");
    expect((body.message as string).length).toBeGreaterThan(0);
  });

  it("answers a JSON-accepting fetch with a JSON 404", async () => {
    const response = await fetch(`${origin}/api/tsks`, { headers: { accept: "application/json" } });
    expect(response.status).toBe(404);
    const body = (await response.json()) as { statusCode: number; statusMessage: string; message?: unknown };
    expect(body).toMatchObject({ statusCode: 404, statusMessage: "Not Found" });
    expect(typeof body.message).toBe("string");
    expect((body.message as string).length).toBeGreaterThan(0);
  });

  it("keeps the HTML error page for a page route", async () => {
    const response = await fetch(`${origin}/nope`, { headers: { accept: "text/html" } });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("still serves the handler that exists", async () => {
    const response = await fetch(`${origin}/api/tasks`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ tasks: [] });
  });
});
