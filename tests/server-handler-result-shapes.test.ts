import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// guide/server-api.md lists "a redirect result" and "an abort result" among the things a server handler may return.
// The only shapes that worked were the tagged ones nobody writes by hand, `{ type: "redirect", to }` and
// `{ type: "abort" }`. Every shape a reader would try from the middleware contract came back as 200 JSON with the
// object as its body - including `{ redirect: "/next" }` and the routeRules shape `{ redirect: { to, statusCode } }` -
// so a handler that meant to redirect answered the browser with data and the page stayed put. A silent success is the
// worst form of this: nothing logs, nothing throws, and the reader sees a 200.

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
  const root = path.join(os.tmpdir(), `resux-handler-results-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "server", "api"), { recursive: true });
  await mkdir(path.join(root, "server", "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "handler-results", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>home</main></template>");
  await writeFile(path.join(root, "pages", "guarded.vue"), "<template><main>guarded</main></template>");

  const handler = (body: string) =>
    `export default defineEventHandler(() => (${body}));\n`;
  await writeFile(path.join(root, "server", "api", "redirect-string.ts"), handler(`{ redirect: "/next" }`));
  await writeFile(
    path.join(root, "server", "api", "redirect-object.ts"),
    handler(`{ redirect: { to: "/next", statusCode: 301 } }`),
  );
  await writeFile(
    path.join(root, "server", "api", "redirect-tagged.ts"),
    handler(`{ type: "redirect", to: "/next", statusCode: 307 }`),
  );
  await writeFile(
    path.join(root, "server", "api", "abort-tagged.ts"),
    handler(`{ type: "abort", statusCode: 401, message: "Unauthorized" }`),
  );
  await writeFile(
    path.join(root, "server", "api", "abort-flag.ts"),
    handler(`{ abort: true, statusCode: 401 }`),
  );
  await writeFile(path.join(root, "server", "api", "forbidden.ts"), handler("false"));
  await writeFile(path.join(root, "server", "api", "json.ts"), handler(`{ ok: true, redirectTarget: "/next" }`));
  // Server middleware goes through the same result writer, so the same shapes have to work there.
  await writeFile(
    path.join(root, "server", "middleware", "guard.ts"),
    `export default defineEventHandler((event) => {
  if (event.path === "/guarded") return { redirect: "/login" };
  return undefined;
});\n`,
  );

  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 180000);

describe("a server handler's redirect result", () => {
  it("redirects on { redirect: string }", async () => {
    const response = await fetch(`${origin}/api/redirect-string`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/next");
    expect(await response.text()).toBe("");
  });

  it("redirects on the routeRules shape { redirect: { to, statusCode } }", async () => {
    const response = await fetch(`${origin}/api/redirect-object`, { redirect: "manual" });
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/next");
  });

  it("keeps working on the tagged { type: \"redirect\" } shape", async () => {
    const response = await fetch(`${origin}/api/redirect-tagged`, { redirect: "manual" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("/next");
  });
});

describe("a server handler's abort result", () => {
  it("aborts on { type: \"abort\" }", async () => {
    const response = await fetch(`${origin}/api/abort-tagged`);
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("Unauthorized");
  });

  it("aborts on { abort: true }", async () => {
    const response = await fetch(`${origin}/api/abort-flag`);
    expect(response.status).toBe(401);
  });

  it("keeps false as a forbidden response", async () => {
    const response = await fetch(`${origin}/api/forbidden`);
    expect(response.status).toBe(403);
  });
});

describe("a result that is not a redirect or an abort", () => {
  it("is still JSON data, including an object that names a redirect target under another key", async () => {
    const response = await fetch(`${origin}/api/json`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, redirectTarget: "/next" });
  });
});

describe("a server middleware redirect result", () => {
  it("redirects on { redirect: string }", async () => {
    const response = await fetch(`${origin}/guarded`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/login");
  });
});
