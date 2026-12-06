import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A 1x1 transparent PNG, used for both the real image and the configured fallback.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH8wS9JAAAAAElFTkSuQmCC",
  "base64",
);

const cleanup: Array<() => Promise<unknown>> = [];
let base = "";

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-fallback-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "pages"));
  await mkdir(path.join(root, "public/img"), { recursive: true });
  await writeFile(
    path.join(root, "pages/index.vue"),
    '<template><main><ResuxImg src="/img/real.png" alt="a" fallback-src="/img/fallback.png" loading="lazy" /></main></template>',
  );
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-fallback", type: "module" }));
  await writeFile(path.join(root, "public/img/real.png"), PNG);
  await writeFile(path.join(root, "public/img/fallback.png"), PNG);
  await writeFile(path.join(root, "public/notes.txt"), "not an image\n");
  await buildProject(root);
  const server = createServer(createResuxNodeHandler({ appRoot: root }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanup.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  base = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  for (const close of cleanup.reverse()) await close();
});

it("carries the configured fallback on the transform request", async () => {
  const html = await (await fetch(`${base}/`)).text();
  expect(html).toContain("fallback=%2Fimg%2Ffallback.png");
});

it("answers a missing source with the fallback instead of an error", async () => {
  const response = await fetch(`${base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64&fallback=%2Fimg%2Ffallback.png`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(response.headers.get("cache-control")).toContain("max-age=60");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
});

it("answers a failed transform with the fallback instead of an error", async () => {
  const response = await fetch(`${base}/__resux/image?src=%2Fnotes.txt&w=64&fallback=%2Fimg%2Ffallback.png`);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("x-resux-image-fallback")).toBe("1");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
});

it("refuses a fallback on another origin and keeps the original error", async () => {
  const response = await fetch(
    `${base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64&fallback=${encodeURIComponent("https://example.com/x.png")}`,
  );
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Image source request failed with status 404." });
});

it("keeps the JSON error when no fallback is configured", async () => {
  const response = await fetch(`${base}/__resux/image?src=%2Fimg%2Fmissing.png&w=64`);
  expect(response.status).toBe(404);
  expect(response.headers.get("content-type")).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Image source request failed with status 404." });
});
