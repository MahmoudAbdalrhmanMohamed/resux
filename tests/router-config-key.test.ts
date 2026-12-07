import { afterEach, describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// `router: { viewTransition: true }` is how the docs turn view transitions on for the whole app, and the client
// runtime reads it (config.public.router). The build used to warn that "router" is not a recognised config key.

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function buildFixture(config: string): Promise<{ warnings: string[]; html: string }> {
  const root = path.join(os.tmpdir(), `resux-router-key-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name: "router-key", private: true, type: "module" }));
  await write(root, "pages/index.vue", "<template><main>ok</main></template>");
  await write(root, "resux.config.ts", config);
  const warnings: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });
  try {
    await buildProject(root, path.join(root, ".resux"));
  } finally {
    warn.mockRestore();
  }
  const html = await readFile(path.join(root, ".resux", "public", "index.html"), "utf8").catch(() => "");
  return { warnings, html };
}

describe("router config key", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is a recognised key and does not warn", async () => {
    const { warnings } = await buildFixture(`export default { router: { viewTransition: true } };\n`);
    expect(warnings.join("\n")).not.toContain("not a recognised Resux config key");
  });
});
