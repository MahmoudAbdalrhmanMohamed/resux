import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runResuxCli } from "../src/cli.ts";

/**
 * A project that sets `compatibilityDate` gets that date in the generated `nitro.config.ts`. Without it the file keeps
 * the date Resux has always written, so an app that never set one builds exactly as before.
 */
const tempRoots: string[] = [];

afterEach(async () => {
  process.exitCode = 0;
  for (const root of tempRoots.splice(0, tempRoots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function createProject(prefix: string, configSource: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), `${prefix}-`));
  tempRoots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "layouts"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "layouts", "default.vue"), "<template><div><slot /></div></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), configSource, "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "resux-compatibility-date", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

const readNitroConfig = async (root: string): Promise<string> =>
  readFile(path.join(root, "nitro.config.ts"), "utf8");

describe("generated nitro.config.ts compatibilityDate", () => {
  it("uses the project's compatibilityDate", async () => {
    const root = await createProject("resux-compat-set", 'export default defineResuxConfig({ compatibilityDate: "2024-01-01" })\n');
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain('compatibilityDate: "2024-01-01"');
  }, 120_000);

  it("keeps the framework's generated default when the project sets none", async () => {
    const root = await createProject("resux-compat-unset", "export default defineResuxConfig({})\n");
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain('compatibilityDate: "2026-05-02"');
  }, 120_000);

  it("falls back to the resolver default for a value that is not a date", async () => {
    const root = await createProject("resux-compat-invalid", 'export default defineResuxConfig({ compatibilityDate: "soon" })\n');
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain('compatibilityDate: "2026-05-20"');
  }, 120_000);

  it("never rewrites a nitro.config.ts the project already has", async () => {
    const root = await createProject("resux-compat-existing", 'export default defineResuxConfig({ compatibilityDate: "2024-01-01" })\n');
    await writeFile(path.join(root, "nitro.config.ts"), 'export default { compatibilityDate: "2023-03-03" }\n', "utf8");
    await runResuxCli(["prepare", root]);
    expect(await readNitroConfig(root)).toContain('"2023-03-03"');
  }, 120_000);
});
