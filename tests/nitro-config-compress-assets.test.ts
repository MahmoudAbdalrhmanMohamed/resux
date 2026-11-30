import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runResuxCli } from "../src/cli.ts";

const roots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("generated nitro.config.ts", () => {
  it("compresses public assets so the runtime client ships as .br and .gz", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "resux-nitro-compress-"));
    roots.push(root);
    await mkdir(path.join(root, "pages"), { recursive: true });
    await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
    await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
    await writeFile(
      path.join(root, "package.json"),
      `${JSON.stringify({ name: "compress-test", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
      "utf8",
    );
    await runResuxCli(["check", root, "--fix"]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(config).toMatch(/^\s*compressPublicAssets: true,$/m);
  }, 60000);
});
