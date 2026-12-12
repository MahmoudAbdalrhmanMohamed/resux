import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// Two page middlewares that redirect to each other left the browser on its own "too many redirects" page and the
// server said nothing. The first redirect from a path now names the loop once. The response itself is unchanged.

const closers: Array<() => Promise<void>> = [];
afterAll(async () => {
  await Promise.all(closers.map((close) => close()));
});

let origin = "";
const warnings: string[] = [];

beforeAll(async () => {
  const root = path.join(os.tmpdir(), `resux-redirect-loop-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "middleware"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "loop", private: true, type: "module" }));
  await writeFile(path.join(root, "middleware", "a.ts"), "export default defineResuxRouteMiddleware(() => navigateTo('/b'));\n");
  await writeFile(path.join(root, "middleware", "b.ts"), "export default defineResuxRouteMiddleware(() => navigateTo('/a'));\n");
  await writeFile(path.join(root, "middleware", "c.ts"), "export default defineResuxRouteMiddleware(() => navigateTo('/home'));\n");
  await writeFile(path.join(root, "pages", "a.vue"), `<script setup>definePageMeta({ middleware: 'a' })</script><template><main>a</main></template>`);
  await writeFile(path.join(root, "pages", "b.vue"), `<script setup>definePageMeta({ middleware: 'b' })</script><template><main>b</main></template>`);
  await writeFile(path.join(root, "pages", "old.vue"), `<script setup>definePageMeta({ middleware: 'c' })</script><template><main>old</main></template>`);
  await writeFile(path.join(root, "pages", "home.vue"), "<template><main>home</main></template>");
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    handler(request, response);
  });
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  closers.push(async () => {
    console.warn = original;
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}, 120000);

describe("route middleware redirect loop", () => {
  it("warns once with the chain that looped and still answers with the redirect", async () => {
    const first = await fetch(`${origin}/a`, { redirect: "manual" });
    expect(first.status).toBe(302);
    expect(first.headers.get("location")).toBe("/b");
    await fetch(`${origin}/a`, { redirect: "manual" });
    const loops = warnings.filter((line) => line.includes("redirects in a loop"));
    expect(loops).toHaveLength(1);
    expect(loops[0]).toContain("/a -> /b -> /a");
  });

  it("does not warn for a redirect that ends on a page", async () => {
    const response = await fetch(`${origin}/old`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(warnings.some((line) => line.includes("/old"))).toBe(false);
  });
});
