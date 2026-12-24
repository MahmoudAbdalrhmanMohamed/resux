import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

interface RunningServer {
  origin: string;
  close(): Promise<void>;
}

const activeServers: RunningServer[] = [];

afterAll(async () => {
  await Promise.all(activeServers.map((server) => server.close()));
});

describe("route middleware and server middleware integration", () => {
  it("runs global + named route middleware on SSR and preserves server/middleware behavior", async () => {
    const root = path.join(os.tmpdir(), `resux-node-middleware-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "middleware"), { recursive: true });
    await mkdir(path.join(root, "server", "middleware"), { recursive: true });
    await writeFile(path.join(root, "pages", "index.vue"), `<script setup>definePageMeta({ middleware: "auth" })</script><template><main>Home</main></template>`);
    await writeFile(path.join(root, "pages", "login.vue"), "<template><main>Login</main></template>");
    await writeFile(path.join(root, "pages", "open.vue"), "<template><main>Open</main></template>");
    await writeFile(path.join(root, "pages", "denied.vue"), `<script setup>definePageMeta({ middleware: "deny" })</script><template><main>Denied</main></template>`);
    await writeFile(
      path.join(root, "middleware", "log.global.ts"),
      `export default defineResuxRouteMiddleware((to) => {
  globalThis.__RESUX_GLOBAL_MW_RUNS__ = (globalThis.__RESUX_GLOBAL_MW_RUNS__ ?? 0) + 1
  if (to.path === "/open") {
    return { redirect: "/login" }
  }
})`
    );
    await writeFile(
      path.join(root, "middleware", "auth.ts"),
      `export default defineResuxRouteMiddleware(() => navigateTo("/login"))`
    );
    await writeFile(
      path.join(root, "middleware", "deny.ts"),
      `export default defineResuxRouteMiddleware(() => false)`
    );
    await writeFile(
      path.join(root, "server", "middleware", "headers.ts"),
      `export default defineServerMiddleware((event) => {
  setHeader(event, "x-server-middleware", "true")
})`
    );

    const port = await reservePort();
    await writeSiteUrlConfig(root, port);
    await buildProject(root);
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const server = await startServer((request, response) => {
      nodeHandler(request, response);
    }, port);
    activeServers.push(server);

    (globalThis as { __RESUX_GLOBAL_MW_RUNS__?: number }).__RESUX_GLOBAL_MW_RUNS__ = 0;

    const indexResponse = await fetch(`${server.origin}/`, { redirect: "manual" });
    expect(indexResponse.status).toBe(302);
    expect(indexResponse.headers.get("location")).toBe("/login");
    expect(indexResponse.headers.get("x-server-middleware")).toBe("true");

    const openResponse = await fetch(`${server.origin}/open`, { redirect: "manual" });
    expect(openResponse.status).toBe(302);
    expect(openResponse.headers.get("location")).toBe("/login");
    expect(openResponse.headers.get("x-server-middleware")).toBe("true");

    const deniedResponse = await fetch(`${server.origin}/denied`, { redirect: "manual", headers: { accept: "text/html" } });
    expect(deniedResponse.status).toBe(403);
    // The framework's own error page when the app has none, so the refusal reads as a page rather than a bare string.
    expect(deniedResponse.headers.get("content-type")).toContain("text/html");
    expect(await deniedResponse.text()).toContain("Forbidden");
    expect(deniedResponse.headers.get("x-server-middleware")).toBe("true");

    const loginResponse = await fetch(`${server.origin}/login`, { redirect: "manual" });
    expect(loginResponse.status).toBe(200);
    expect(loginResponse.headers.get("x-server-middleware")).toBe("true");
    expect(await loginResponse.text()).toContain("<main>Login</main>");

    expect((globalThis as { __RESUX_GLOBAL_MW_RUNS__?: number }).__RESUX_GLOBAL_MW_RUNS__).toBeGreaterThanOrEqual(4);
  }, 30000);

  it("returns safe responses for malformed paths, unknown routes, and missing image sources", async () => {
    const root = path.join(os.tmpdir(), `resux-node-safe-routes-${Date.now()}`);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await mkdir(path.join(root, "public", "media-test", "videos"), { recursive: true });
    await writeFile(
      path.join(root, "pages", "index.vue"),
      '<template><main>Home</main><Teleport to="#teleports"><aside id="route-payload-teleport">Payload</aside></Teleport></template>',
    );
    await writeFile(path.join(root, "public", "media-test", "videos", "sample-video.mp4"), Buffer.from("resux-video-fixture"));

    const port = await reservePort();
    await writeSiteUrlConfig(root, port);
    await buildProject(root);
    const nodeHandler = createResuxNodeHandler({ appRoot: root });
    const server = await startServer((request, response) => {
      nodeHandler(request, response);
    }, port);
    activeServers.push(server);

    const malformedResponse = await fetch(`${server.origin}//`, { redirect: "manual" });
    expect(malformedResponse.status).toBe(404);

    const unknownResponse = await fetch(`${server.origin}/unknown-route`, { redirect: "manual", headers: { accept: "text/html" } });
    expect(unknownResponse.status).toBe(404);
    expect(await unknownResponse.text()).toContain("Not Found");

    const badRoutePayload = await fetch(`${server.origin}/__resux/route?path=%2F%2F`, { redirect: "manual" });
    expect(badRoutePayload.status).toBe(400);

    const routePayloadResponse = await fetch(`${server.origin}/__resux/route?path=%2F`);
    expect(routePayloadResponse.status).toBe(200);
    const routePayload = await routePayloadResponse.json() as {
      html?: string;
      teleports?: unknown;
    };
    expect(routePayload.html).toContain("resux-teleport-source:");
    expect(routePayload.teleports).toBeUndefined();

    const missingImageResponse = await fetch(
      `${server.origin}/__resux/image?src=%2Fmedia-test%2Fimages%2Fmissing.jpg&w=860&fit=cover`,
      { redirect: "manual" }
    );
    expect(missingImageResponse.status).toBe(404);
    expect(missingImageResponse.headers.get("cache-control")).toBe("no-store");

    const placeholderResponse = await fetch(`${server.origin}/__resux/resux-placeholder.svg`);
    expect(placeholderResponse.status).toBe(200);
    expect(placeholderResponse.headers.get("content-type")).toContain("image/svg+xml");

    const proxiedVideoResponse = await fetch(
      `${server.origin}/__resux/video?src=%2Fmedia-test%2Fvideos%2Fsample-video.mp4`,
      { redirect: "manual" },
    );
    expect(proxiedVideoResponse.status).toBe(200);
    expect(await proxiedVideoResponse.text()).toBe("resux-video-fixture");

    const missingVideoResponse = await fetch(
      `${server.origin}/__resux/video?src=%2Fmedia-test%2Fvideos%2Fmissing-video.mp4`,
      { redirect: "manual" },
    );
    expect(missingVideoResponse.status).toBe(404);

    const invalidGeneratedVideoResponse = await fetch(
      `${server.origin}/_resux/generated/videos/invalid.mp4?src=%2Fmedia-test%2Fvideos%2Fsample-video.mp4&format=mp4`,
      { redirect: "manual" },
    );
    expect(invalidGeneratedVideoResponse.status).toBe(404);
  }, 30000);
});

/**
 * The media endpoint resolves a same-origin source against the app's configured origin, so a test app that serves its
 * own assets has to state one - and it has to be the port the server will listen on, which means reserving it first.
 */
async function reservePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function writeSiteUrlConfig(root: string, port: number): Promise<void> {
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ siteUrl: ${JSON.stringify(`http://127.0.0.1:${port}`)} });\n`,
  );
}

async function startServer(
  handler: (request: IncomingMessage, response: ServerResponse) => void,
  port = 0
): Promise<RunningServer> {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Unable to resolve test server address.");
  }

  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
            return;
          }
          resolve();
        });
      })
  };
}
