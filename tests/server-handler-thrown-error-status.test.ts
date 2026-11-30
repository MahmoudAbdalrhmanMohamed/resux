import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { createServerHandlerErrorResponse } from "../src/server-handler-error.ts";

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

describe("a server handler that throws an error with a status", () => {
  it("answers with that status instead of 500", async () => {
    const root = path.join(os.tmpdir(), `resux-handler-throw-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "server", "api"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "handler-throw", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>");
    await writeFile(
      path.join(root, "server", "api", "missing.get.ts"),
      `import { createError } from "resuxjs/runtime";\nexport default defineEventHandler(() => { throw createError({ statusCode: 404, statusMessage: "Product not found", message: "No product 9", data: { id: 9 } }); });\n`,
    );
    await writeFile(
      path.join(root, "server", "api", "secret.get.ts"),
      `import { createError } from "resuxjs/runtime";\nexport default defineEventHandler(() => { throw createError({ statusCode: 503, message: "db password is hunter2" }); });\n`,
    );
    await writeFile(
      path.join(root, "server", "api", "plain.get.ts"),
      `export default defineEventHandler(() => { throw new Error("plain failure"); });\n`,
    );
    await buildProject(root);
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => {
      nodeHandler(request, response);
    });

    const missing = await fetch(`${origin}/api/missing`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("application/json");
    expect(await missing.json()).toEqual({ statusCode: 404, statusMessage: "Product not found", message: "No product 9", data: { id: 9 } });

    const secret = await fetch(`${origin}/api/secret`);
    expect(secret.status).toBe(503);
    const secretText = await secret.text();
    expect(secretText).not.toContain("hunter2");
    expect(JSON.parse(secretText)).toEqual({ statusCode: 503, statusMessage: "Service Unavailable" });

    const plain = await fetch(`${origin}/api/plain`);
    expect(plain.status).toBe(500);
  }, 60000);

  it("ignores errors without a valid 4xx/5xx status", () => {
    expect(createServerHandlerErrorResponse(new Error("x"))).toBeNull();
    expect(createServerHandlerErrorResponse("boom")).toBeNull();
    for (const statusCode of [200, 302, 399, 600, 404.5, "404"]) {
      expect(createServerHandlerErrorResponse(Object.assign(new Error("x"), { statusCode }))).toBeNull();
    }
  });
});
