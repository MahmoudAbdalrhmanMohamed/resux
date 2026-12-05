import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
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

async function scaffold(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-generated-public-${name}-`));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name, private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

// Modules emit public files into `.resux/public`. Nitro only serves a directory that is listed in `publicAssets`, and it
// indexes those directories during the build, so the entry has to be in the config before the build runs.

describe("generated public directory", () => {
  it("is served from a freshly generated nitro.config.ts", async () => {
    const root = await scaffold("generate");
    await runResuxCli(["check", root, "--fix"]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(config).toContain('dir: ".resux/public"');
    expect(config).toMatch(/dir:\s*"\.resux\/public",\s*\n\s*baseURL:\s*"\/",\s*\n\s*fallthrough:\s*true/);
    await stat(path.join(root, ".resux", "public"));
  }, 60000);

  it("is added once to a config written by an older version", async () => {
    const root = await scaffold("existing");
    await writeFile(
      path.join(root, "nitro.config.ts"),
      `export default {\n  publicAssets: [\n    {\n      dir: "public",\n      baseURL: "/"\n    },\n    {\n      dir: ".resux/client",\n      baseURL: "/__resux",\n      fallthrough: true\n    }\n  ]\n};\n`,
      "utf8",
    );
    await runResuxCli(["prepare", root]);
    const once = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(once.match(/dir: "\.resux\/public"/g)).toHaveLength(1);
    await runResuxCli(["prepare", root]);
    const twice = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(twice).toBe(once);
  }, 60000);

  it("is added to a config that lists no public assets at all", async () => {
    const root = await scaffold("no-list");
    await writeFile(path.join(root, "nitro.config.ts"), "export default { routeRules: {} };\n", "utf8");
    await runResuxCli(["prepare", root]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(config).toContain('dir: ".resux/public"');
  }, 60000);
});
