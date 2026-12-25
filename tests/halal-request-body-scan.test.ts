import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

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

// The flagged phrase only ever exists in request bodies sent by the test
// client, so no build-time scan can see it.
const FLAGGED_BODY = JSON.stringify({ note: "visit our online casino jackpot" });

describe("halal request-body scanning", () => {
  async function scaffoldApp(): Promise<string> {
    const root = path.join(os.tmpdir(), `resux-body-scan-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "server", "api"), { recursive: true });
    await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "body-scan", private: true, type: "module" }));
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>body scan app</main></template>");
    await writeFile(
      path.join(root, "resux.config.ts"),
      `export default { routeRules: { "/api/echo": { halalScanBody: true } } };\n`,
    );
    await writeFile(
      path.join(root, "server", "api", "echo.post.ts"),
      `import { readBody } from "resuxjs/runtime";\nexport default defineEventHandler(async (event) => ({ received: await readBody(event) }));\n`,
    );
    await writeFile(
      path.join(root, "server", "api", "free.post.ts"),
      `import { readBody } from "resuxjs/runtime";\nexport default defineEventHandler(async (event) => { const body = await readBody(event); return { receivedLength: String(body?.note ?? "").length }; });\n`,
    );
    await writeFile(
      path.join(root, "server", "api", "vetted.post.ts"),
      // The app root is passed the way a deployed handler passes it: the server's own directory, not one resolved from
      // the framework's module, which in a bundled deployment is a different directory.
      `import { readHalalBody } from "resuxjs/halal";\nexport default defineEventHandler(async (event) => ({ received: await readHalalBody(event, { appRoot: ${JSON.stringify(root)} }) }));\n`,
    );
    await buildProject(root);
    // A build without a signing secret signs its report with an ephemeral one and leaves that secret in the process
    // environment. Build and start are separate processes in a real deployment, so drop it here; otherwise the next
    // handler in this file sees a secret it cannot verify and the guard rejects the start.
    delete process.env.RESUX_HALAL_REPORT_SIGNING_SECRET;
    return root;
  }

  it("blocks a flagged body on an opted-in route and never runs the handler", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: FLAGGED_BODY,
    });
    expect(response.status).toBe(451);
    const body = await response.text();
    expect(body).not.toContain("sino");
    vi.restoreAllMocks();
  });

  it("passes a clean body to the handler with readBody intact", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    const response = await fetch(`${origin}/api/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "sourdough bread" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: { note: "sourdough bread" } });
  });

  it("does not scan bodies on routes without the rule", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/free`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: FLAGGED_BODY,
    });
    expect(response.status).toBe(200);
    // The handler ran and read the flagged body; echoing it back would trip
    // response scanning, so the handler returns a clean derived length.
    expect((await response.json()).receivedLength).toBe(JSON.parse(FLAGGED_BODY).note.length);
    vi.restoreAllMocks();
  });

  it("readHalalBody rejects a flagged body with 451 and a safe message", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/vetted`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: FLAGGED_BODY,
    });
    expect(response.status).toBe(451);
    const text = await response.text();
    expect(text).not.toContain("sino");
    expect(JSON.parse(text).statusCode).toBe(451);
    vi.restoreAllMocks();
  });

  // A body the server cannot parse is still a body, and its content was never inspected. Returning it as absent is the
  // one outcome Halal Core must not produce: the handler runs, the content goes through, and nothing was scanned.
  it("readHalalBody refuses a body it could not read instead of treating it as absent", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    vi.spyOn(console, "warn").mockImplementation(() => {});
    const response = await fetch(`${origin}/api/vetted`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Truncated JSON holding a flagged phrase: the parser fails before any rule sees the text.
      body: '{"note": "online casino jackpot"',
    });
    expect(response.status).toBe(451);
    expect(await response.text()).not.toContain("sino");
    vi.restoreAllMocks();
  });

  it("readHalalBody returns a clean body parsed", async () => {
    const root = await scaffoldApp();
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const origin = await startServer((request, response) => nodeHandler(request, response));

    const response = await fetch(`${origin}/api/vetted`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "mint tea" }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ received: { note: "mint tea" } });
  });
});
