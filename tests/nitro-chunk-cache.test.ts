import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { runResuxCli } from "../src/cli.ts";

const roots: string[] = [];
const IMMUTABLE = "public, max-age=31536000, immutable";
const CHUNK_RULE = `"/__resux/chunks/**": { headers: { "cache-control": "${IMMUTABLE}" } }`;

afterEach(async () => {
  process.exitCode = 0;
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function scaffold(name: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `resux-chunk-cache-${name}-`));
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

// The immutable rule is only safe because every file in the folder carries a content hash. These tests pin both
// halves of that: the rule is written into every generated and existing config, and the folder really only holds
// hashed names.

describe("hashed chunk caching", () => {
  it("writes an immutable rule for the hashed chunk folder into a new nitro.config.ts", async () => {
    const root = await scaffold("generate");
    await runResuxCli(["check", root, "--fix"]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(config).toContain(CHUNK_RULE);
    expect(config).toContain(`"/__resux/runtime/**": { headers: { "cache-control": "${IMMUTABLE}" } }`);
    // Unhashed paths keep the no-store default.
    expect(config).toMatch(/"\/\*\*": \{\s*headers: \{\s*"cache-control": "no-store"/);
  }, 60000);

  it("adds the chunk rule to an existing config once, next to the api rule", async () => {
    const root = await scaffold("existing");
    await writeFile(
      path.join(root, "nitro.config.ts"),
      `export default {\n  routeRules: {\n    "/api/**": { headers: { "cache-control": "no-store" } }\n  }\n};\n`,
      "utf8",
    );
    await runResuxCli(["prepare", root]);
    const once = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(once).toContain('"/__resux/chunks/**"');
    expect(once).toContain('"/__resux/runtime/**"');
    await runResuxCli(["prepare", root]);
    const twice = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(twice.match(/"\/__resux\/chunks\/\*\*"/g)).toHaveLength(1);
    expect(twice).toBe(once);
  }, 60000);

  it("adds the chunk rule to an existing config that has no api rule", async () => {
    const root = await scaffold("no-api");
    await writeFile(path.join(root, "nitro.config.ts"), "export default { routeRules: {} };\n", "utf8");
    await runResuxCli(["prepare", root]);
    const config = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(config).toContain('"/__resux/chunks/**"');
  }, 60000);

  it("keeps the default template's chunk rule in sync", async () => {
    const template = await readFile(path.resolve(__dirname, "../templates/default/nitro.config.ts"), "utf8");
    expect(template).toContain('"/__resux/chunks/**"');
    expect(template).toContain(`"cache-control": "${IMMUTABLE}"`);
  });

  it("emits only content-hashed file names into the chunk folder", async () => {
    const root = await scaffold("names");
    await buildProject(root, path.join(root, ".resux"));
    const chunksDir = path.join(root, ".resux", "client", "chunks");
    const files = (await readdir(chunksDir)).filter((name) => !/\.(br|gz)$/.test(name));
    expect(files.length).toBeGreaterThan(0);
    for (const name of files) {
      expect(name).toMatch(/^[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(mjs|js|css)$/);
    }
  }, 120000);
});
