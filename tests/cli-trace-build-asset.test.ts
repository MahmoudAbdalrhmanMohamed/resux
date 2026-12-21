import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { serveResuxAsset } from "../src/server/runtime.ts";

// `--trace-build` promises a `[resux:trace-build]` line when an asset request resolves to a file that is not there.
// The flag had no test at all, so nothing held the line to its shape: it names the request path and the path it
// resolved to, which is what tells a reader whether the build is stale or the URL is wrong.

const roots: string[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  delete process.env.RESUX_TRACE_BUILD;
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function outDir(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-trace-build-"));
  roots.push(root);
  await mkdir(path.join(root, "client", "chunks"), { recursive: true });
  await writeFile(path.join(root, "client", "chunks", "present.mjs"), "export {};\n", "utf8");
  return root;
}

function fakeResponse() {
  return {
    statusCode: 0,
    body: "",
    writeHead(status: number) {
      this.statusCode = status;
      return this;
    },
    end(body?: string) {
      this.body = body ?? "";
      return this;
    },
  };
}

it("prints the documented trace line for an asset that is not in the build", async () => {
  const root = await outDir();
  process.env.RESUX_TRACE_BUILD = "1";
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const response = fakeResponse();

  await serveResuxAsset({} as never, response as never, root, path.join(root, "public"), "/__resux/chunks/missing.mjs");

  expect(response.statusCode).toBe(404);
  const text = warn.mock.calls.map((call) => String(call[0])).join("\n");
  expect(text).toContain("[resux:trace-build] asset missing for /__resux/chunks/missing.mjs");
  expect(text).toContain(path.join(root, "client", "chunks", "missing.mjs"));
});

it("stays quiet without the flag", async () => {
  const root = await outDir();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const missing = fakeResponse();
  await serveResuxAsset({} as never, missing as never, root, path.join(root, "public"), "/__resux/chunks/missing.mjs");
  expect(missing.statusCode).toBe(404);
  expect(warn.mock.calls.map((call) => String(call[0])).join("\n")).not.toContain("trace-build");
});
