import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";
import { runResuxCli } from "../src/cli.ts";

const cleanup: Array<() => Promise<unknown>> = [];
afterAll(async () => { for (const close of cleanup.reverse()) await close(); });

it("keeps Nitro from dispatching documented Resux API/routes as raw h3 handlers", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-event-config-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "pages"));
  await writeFile(path.join(root, "pages/index.vue"), "<template><main>Home</main></template>");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "event-config", type: "module", dependencies: { resuxjs: "workspace:*" } }));
  await writeFile(path.join(root, "nitro.config.ts"), 'export default { scanDirs: [".resux-nitro", "server"], ignore: ["./plugins/**"], customFlag: true };\n');
  await runResuxCli(["prepare", root]);
  const first = await readFile(path.join(root, "nitro.config.ts"), "utf8");
  expect(first).toContain('"api/**"');
  expect(first).toContain('"routes/**"');
  expect(first).toContain('"./plugins/**"');
  expect(first).toContain("customFlag: true");
  await runResuxCli(["prepare", root]);
  expect(await readFile(path.join(root, "nitro.config.ts"), "utf8")).toBe(first);
});

it("auto-imports createError so a documented missing resource answers 404", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-event-error-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "pages"));
  await mkdir(path.join(root, "server/api/products"), { recursive: true });
  await writeFile(path.join(root, "pages/index.vue"), "<template><main>Home</main></template>");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "event-error", type: "module", dependencies: { resuxjs: "workspace:*" } }));
  await writeFile(path.join(root, "server/api/products/[id].get.ts"), `export default defineEventHandler(event => {
    if (event.params.id !== "1") throw createError({ statusCode: 404, statusMessage: "Product not found" });
    return { path: event.path, method: event.method, query: event.query, params: event.params };
  });`);
  await writeFile(path.join(root, "server/api/explicit.get.ts"), `import { createError } from "resuxjs/runtime";
    export default defineEventHandler(() => { throw createError({ statusCode: 409, statusMessage: "Explicit" }); });`);
  await writeFile(path.join(root, "server/api/local.get.ts"), `const createError = () => new Error("Local");
    export default defineEventHandler(() => ({ message: createError().message }));`);
  await buildProject(root);
  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>(resolve => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const base = `http://127.0.0.1:${address.port}`;
  expect(await (await fetch(`${base}/api/products/1?q=a&q=b`)).json()).toEqual({
    path: "/api/products/1", method: "GET", query: { q: ["a", "b"] }, params: { id: "1" },
  });
  expect((await fetch(`${base}/api/products/missing`)).status).toBe(404);
  expect((await fetch(`${base}/api/explicit`)).status).toBe(409);
  expect(await (await fetch(`${base}/api/local`)).json()).toEqual({ message: "Local" });
});
