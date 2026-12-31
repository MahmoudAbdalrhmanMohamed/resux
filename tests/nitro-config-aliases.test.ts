import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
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
  // The config the framework writes imports resuxjs, so the project resolves it from its own node_modules.
  await mkdir(path.join(root, "node_modules"), { recursive: true });
  await symlink(path.resolve(import.meta.dirname, ".."), path.join(root, "node_modules", "resuxjs"), "dir");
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
    expect(out).toContain('customFlag: "keep-me"');
    // What matters is the value Nitro receives, not that a line is present: the aliases have to name the directory the
    // config itself resolves, canonically, because a spelling that differs from the ids Vite and Nitro resolve is what
    // gave one file two URLs. The config is executed for that reason.
    const config = (await import(`${pathToFileURL(configFile).href}?t=${Date.now()}`)).default as { alias: Record<string, string> };
    expect(config.alias["@"]).toBe(await realpath(root));
    expect(config.alias["~"]).toBe(await realpath(root));
    expect(out).not.toContain('"@": process.cwd()');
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
    const template = await readFile(path.resolve(import.meta.dirname, "../templates/default/nitro.config.ts"), "utf8");
    // The template carries the same block the generator writes - compared byte for byte in
    // scaffold-nitro-config-matches-prepare - so it names the file's own directory rather than the cwd it was generated
    // in, which is what makes it the same file on every machine.
    expect(template).toContain('"@": appRootAlias');
    expect(template).toContain('"~": appRootAlias');
    expect(template).toContain("fileURLToPath(import.meta.url)");
    expect(template).not.toContain('"@": process.cwd()');
  });
});
