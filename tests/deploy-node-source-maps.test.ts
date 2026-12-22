import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { moveServerSourceMaps } from "../src/deploy/node.js";

// A source map is a debugging aid, not something a server reads while it serves. On a minimal app the maps were 688 KB
// of a 4,074 KB node artifact. They move out of the artifact and stay in the build output, so a production stack trace
// can still be read.

const roots: string[] = [];

afterEach(async () => {
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

it("moves the server's maps out of the artifact and keeps them under .output", async () => {
  const appRoot = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-maps-"));
  roots.push(appRoot);
  const serverRoot = path.join(appRoot, ".output", "server");
  await mkdir(path.join(serverRoot, "chunks", "raw"), { recursive: true });
  await writeFile(path.join(serverRoot, "index.mjs"), "export {};\n");
  await writeFile(path.join(serverRoot, "index.mjs.map"), "{\"version\":3}");
  await writeFile(path.join(serverRoot, "chunks", "raw", "m1.mjs"), "export {};\n");
  await writeFile(path.join(serverRoot, "chunks", "raw", "m1.mjs.map"), "{\"version\":3}");

  const moved = await moveServerSourceMaps(appRoot, serverRoot);

  expect(moved.count).toBe(2);
  expect(moved.bytes).toBeGreaterThan(0);
  await expect(readFile(path.join(serverRoot, "index.mjs.map"))).rejects.toThrow();
  await expect(readFile(path.join(serverRoot, "chunks", "raw", "m1.mjs.map"))).rejects.toThrow();
  expect(await readFile(path.join(appRoot, ".output", "sourcemaps", "server", "index.mjs.map"), "utf8")).toContain("version");
  expect(await readFile(path.join(appRoot, ".output", "sourcemaps", "server", "chunks", "raw", "m1.mjs.map"), "utf8")).toContain("version");
  expect(await readFile(path.join(serverRoot, "index.mjs"), "utf8")).toContain("export");
});
