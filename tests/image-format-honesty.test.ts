import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/AH8wS9JAAAAAElFTkSuQmCC",
  "base64",
);

const cleanup: Array<() => Promise<unknown>> = [];
let base = "";

beforeAll(async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-format-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, "pages"));
  await mkdir(path.join(root, "public/img"), { recursive: true });
  await writeFile(path.join(root, "pages/index.vue"), "<template><main>Home</main></template>");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-format", type: "module" }));
  await writeFile(path.join(root, "public/img/source.png"), PNG);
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

const transform = (query: string) => fetch(`${base}/__resux/image?src=%2Fimg%2Fsource.png&w=32${query}`);

it("produces every format it says it supports", async () => {
  for (const [requested, expected] of [
    ["webp", "image/webp"],
    ["avif", "image/avif"],
    ["png", "image/png"],
    ["jpeg", "image/jpeg"],
    ["jpg", "image/jpeg"],
    ["gif", "image/gif"],
  ]) {
    const response = await transform(`&f=${requested}`);
    expect(response.status, `f=${requested}`).toBe(200);
    expect(response.headers.get("content-type"), `f=${requested}`).toBe(expected);
  }
});

it("refuses a format it cannot produce instead of serving different bytes", async () => {
  for (const requested of ["tiff", "bmp", "BOGUS"]) {
    const response = await transform(`&f=${requested}`);
    expect(response.status, `f=${requested}`).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = (await response.json()) as { error: string };
    expect(body.error).toContain(`"${requested}"`);
    expect(body.error).toContain("webp, avif, png, jpeg, gif");
  }
});

it("keeps negotiation without an explicit format exactly as it was", async () => {
  const response = await transform("");
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
});
