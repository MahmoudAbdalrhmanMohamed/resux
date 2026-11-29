import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runResuxCli } from "../src/cli.ts";

const tempRoots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function project(nitroConfig: string): Promise<{ root: string; configFile: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-nitro-alias-"));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n", "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "alias-test", private: true, type: "module", dependencies: { resuxjs: "workspace:*" } }, null, 2)}\n`,
    "utf8",
  );
  const configFile = path.join(root, "nitro.config.ts");
  await writeFile(configFile, nitroConfig, "utf8");
  return { root, configFile };
}

describe("nitro config @ and ~ aliases for server handlers", () => {
  it("adds the app-root aliases to an existing Nitro config and keeps user settings", async () => {
    const { root, configFile } = await project(
      `import { defineNitroConfig } from "nitropack/config";\n\nexport default defineNitroConfig({\n  compatibilityDate: "2026-05-02",\n  customFlag: "keep-me"\n});\n`,
    );
    await runResuxCli(["prepare", root]);
    const out = await readFile(configFile, "utf8");
    expect(out).toContain('"@": process.cwd()');
    expect(out).toContain('"~": process.cwd()');
    expect(out).toContain('customFlag: "keep-me"');
  }, 120000);

  it("does not touch a Nitro config that already defines alias", async () => {
    const { root, configFile } = await project(
      `import { defineNitroConfig } from "nitropack/config";\n\nexport default defineNitroConfig({\n  compatibilityDate: "2026-05-02",\n  alias: { "@": "/custom" }\n});\n`,
    );
    await runResuxCli(["prepare", root]);
    const out = await readFile(configFile, "utf8");
    expect(out).toContain('alias: { "@": "/custom" }');
    expect(out).not.toContain("process.cwd()");
  }, 120000);

  it("ships the aliases in the project template", async () => {
    const template = await readFile(path.resolve(__dirname, "../templates/default/nitro.config.ts"), "utf8");
    expect(template).toContain('"@": process.cwd()');
    expect(template).toContain('"~": process.cwd()');
  });
});
