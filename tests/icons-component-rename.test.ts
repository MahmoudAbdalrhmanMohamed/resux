import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The icons module documents a `component` option that renames the icon component (component: "RxIcon"). It was stored
// in runtime config and never used, so <RxIcon name="lucide:check" /> answered 500 "Unknown component <RxIcon>" while
// the built-in <Icon> kept working, and mode: "css" from the same options object did work, which is how it survived.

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
  const root = path.join(os.tmpdir(), `resux-icon-rename-${Date.now()}`);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icon-rename", private: true, type: "module" }));
  await writeFile(path.join(root, "app.vue"), "<template><ResuxLayout><ResuxPage /></ResuxLayout></template>");
  await writeFile(
    path.join(root, "resux.config.ts"),
    'export default defineResuxConfig({ modules: [["resuxjs/icons", { component: "RxIcon" }]] });\n',
  );
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main>
      <RxIcon name="check" />
      <Icon name="check" />
    </main></template>`,
  );
  await buildProject(root);
  const nodeHandler = createResuxNodeHandler({ appRoot: root });
  origin = await startServer((request, response) => {
    nodeHandler(request, response);
  });
}, 120000);

describe("the icons module's documented component rename", () => {
  it("renders the renamed component instead of answering 500", async () => {
    const response = await fetch(`${origin}/`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain("Unknown component");
    expect(html).toContain('data-icon-name="check"');
  });

  it("keeps the built-in Icon tag working on the same site", async () => {
    const response = await fetch(`${origin}/`);
    const html = await response.text();
    const icons = html.match(/data-icon-name="check"/g) ?? [];
    expect(icons.length).toBeGreaterThanOrEqual(2);
  });
});
