import { createServer, get, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A freshly scaffolded app has no error.vue, so its 404, its 500 and a middleware abort all came back as one unstyled
// line of text on white - the first thing a stranger meets when they mistype a URL. The framework now answers with its
// own page: self-contained, with the status, the reason phrase and a way back.
//
// The page goes to a client that asked for a page. A client that did not keeps the one line of text, because a script
// reading the body of a failed request should not have to parse HTML to find out what went wrong.

// What a browser sends.
const BROWSER_ACCEPT = "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8";

// A request as a script sends it. fetch cannot be told to omit Accept (it always adds one), so a request with no Accept
// header at all goes through node:http.
async function rawGet(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; contentType: string; body: string }> {
  return await new Promise((resolve, reject) => {
    const request = get(url, { headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => {
        body += chunk;
      });
      response.on("end", () => {
        resolve({
          status: response.statusCode ?? 0,
          contentType: String(response.headers["content-type"] ?? ""),
          body,
        });
      });
    });
    request.on("error", reject);
    request.end();
  });
}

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

// The withholding rule has an explicit escape hatch, and a shell that exports RESUX_DEBUG_ERRORS=1 turns it off. These
// assertions are about the production answer, so the switch is cleared for them and put back afterwards.
async function withDebugErrorsOff<T>(run: () => Promise<T>): Promise<T> {
  const saved = process.env.RESUX_DEBUG_ERRORS;
  delete process.env.RESUX_DEBUG_ERRORS;
  try {
    return await run();
  } finally {
    if (saved === undefined) {
      delete process.env.RESUX_DEBUG_ERRORS;
    } else {
      process.env.RESUX_DEBUG_ERRORS = saved;
    }
  }
}

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-default-error-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "default-error", private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxPage /></template>");
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "blocked.vue"), "<template><main>blocked</main></template>");
  await writeFile(path.join(root, "pages", "broken-abort.vue"), "<template><main>broken abort</main></template>");
  await writeFile(
    path.join(root, "pages", "boom.vue"),
    `<script setup lang="ts">\nthrow new Error("connection string postgres://user:secret@db/internal");\n</script>\n<template><main>boom</main></template>`,
  );
  await writeFile(
    path.join(root, "middleware", "guard.global.ts"),
    `export default defineResuxRouteMiddleware((to) => {\n`
    + `  if (to.path === "/blocked") {\n`
    + `    return abortNavigation("No access to this page", { statusCode: 403 });\n`
    + `  }\n`
    + `  if (to.path === "/broken-abort") {\n`
    + `    return abortNavigation("db is at postgres://user:secret@db/internal", { statusCode: 500 });\n`
    + `  }\n`
    + `});\n`,
  );
  await buildProject(root);
  origin = await startServer(createResuxNodeHandler({ appRoot: root }));
}, 120_000);

describe("an app with no error.vue", () => {
  it("answers a missing route with the framework's page, not a line of text", async () => {
    const response = await fetch(`${origin}/no-such-page`, { headers: { accept: BROWSER_ACCEPT } });
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("<!doctype html>");
    expect(html).toContain("404");
    expect(html).toContain("Not Found");
    // A way back is the point: the old body had none.
    expect(html).toContain('href="/"');
    expect(html).not.toContain("<script");
    expect(html).not.toMatch(/<(?:img|link)\b/i);
  });

  it("shows a 4xx abort's message on that page", async () => {
    const response = await fetch(`${origin}/blocked`, { headers: { accept: BROWSER_ACCEPT } });
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("403");
    expect(html).toContain("No access to this page");
    expect(html).toContain('href="/"');
  });

  it("withholds a 5xx abort's message on that page too", async () => {
    // A middleware abort reaches the same page by a different route than a page that threw, and it carries its own
    // message. A server error's text can hold a connection string, a path or a token, so the rule is the same on both
    // routes: the reason phrase, never the message. The 4xx case above pins the other half of that rule.
    await withDebugErrorsOff(async () => {
      const response = await fetch(`${origin}/broken-abort`, { headers: { accept: BROWSER_ACCEPT } });
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html).toContain("500");
      expect(html).toContain("Internal Server Error");
      expect(html).not.toContain("postgres://user:secret@db/internal");
      expect(html).not.toContain("db is at");
      // The page has exactly one slot a message can go in, so this holds whatever the message says, not just this one.
      expect(html).not.toContain('class="detail"');
      expect(html).toContain('href="/"');
    });
  });

  it("withholds a 5xx message and shows the reason phrase instead", async () => {
    await withDebugErrorsOff(async () => {
      const response = await fetch(`${origin}/boom`, { headers: { accept: BROWSER_ACCEPT } });
      expect(response.status).toBe(500);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html).toContain("500");
      expect(html).toContain("Internal Server Error");
      expect(html).not.toContain("postgres://user:secret@db/internal");
      expect(html).toContain('href="/"');
    });
  });

  it("keeps the one line of text for a client that did not ask for a page", async () => {
    // No Accept header: what curl, a node:http client and most SDKs send.
    const bare = await rawGet(`${origin}/no-such-page`);
    expect(bare.status).toBe(404);
    expect(bare.contentType).toContain("text/plain");
    expect(bare.body).toBe("Not found");

    // A wildcard is not a request for a page either. curl and fetch both send this one by default.
    const wildcard = await rawGet(`${origin}/no-such-page`, { accept: "*/*" });
    expect(wildcard.status).toBe(404);
    expect(wildcard.contentType).toContain("text/plain");
    expect(wildcard.body).toBe("Not found");

    // A client that refuses text/html is in the same position.
    const refused = await rawGet(`${origin}/no-such-page`, { accept: "text/html;q=0, */*" });
    expect(refused.contentType).toContain("text/plain");
  });

  it("withholds a 5xx message on the text answer too", async () => {
    await withDebugErrorsOff(async () => {
      const response = await rawGet(`${origin}/boom`, { accept: "*/*" });
      expect(response.status).toBe(500);
      expect(response.contentType).toContain("text/plain");
      expect(response.body).toBe("Internal Server Error");
      expect(response.body).not.toContain("postgres://user:secret@db/internal");
    });
  });

  it("still serves the page that exists", async () => {
    const response = await fetch(`${origin}/`);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("home");
  });
});
