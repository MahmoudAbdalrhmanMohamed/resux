import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateDeploymentFiles } from "../src/cli.ts";


const DEFAULT_DATE = "2026-05-02";

const roots: string[] = [];

async function createProject(configSource: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-deploy-compat-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Home</main></template>\n", "utf8");
  await writeFile(path.join(root, "resux.config.ts"), configSource, "utf8");
  await writeFile(
    path.join(root, "package.json"),
    `${JSON.stringify({ name: "deploy-compat-test", private: true, type: "module" }, null, 2)}\n`,
    "utf8",
  );
  return root;
}

// The deploy writer is what decides the date. The CLI's deploy command is the only caller, and its Halal guard needs a
// full production build, so the assertion goes through the writer the command calls.
const deployNitroPreset = (root: string): Promise<void> => generateDeploymentFiles(root, "nitro", true);

const readNitroConfig = (root: string): Promise<string> => readFile(path.join(root, "nitro.config.ts"), "utf8");

describe("resux deploy --preset nitro keeps the project's compatibility date", () => {
  it("writes the configured compatibilityDate instead of the built-in default", async () => {
    const root = await createProject("export default defineResuxConfig({ compatibilityDate: \"2026-01-15\" })\n");
    await deployNitroPreset(root);
    const config = await readNitroConfig(root);
    expect(config).toContain('compatibilityDate: "2026-01-15"');
    expect(config).not.toContain(DEFAULT_DATE);
  });

  it("carries forward a compatibilityDate that lives only in the nitro.config.ts it rewrites", async () => {
    const root = await createProject("export default defineResuxConfig({})\n");
    await writeFile(
      path.join(root, "nitro.config.ts"),
      'import { defineNitroConfig } from "nitropack/config";\n\nexport default defineNitroConfig({\n  compatibilityDate: "2025-11-20"\n});\n',
      "utf8",
    );
    await deployNitroPreset(root);
    const config = await readNitroConfig(root);
    expect(config).toContain('compatibilityDate: "2025-11-20"');
    expect(config).not.toContain(DEFAULT_DATE);
  });

  it("keeps the Resux config date ahead of a date in the nitro config", async () => {
    const root = await createProject("export default defineResuxConfig({ compatibilityDate: \"2026-01-15\" })\n");
    await writeFile(
      path.join(root, "nitro.config.ts"),
      'import { defineNitroConfig } from "nitropack/config";\n\nexport default defineNitroConfig({\n  compatibilityDate: "2025-11-20"\n});\n',
      "utf8",
    );
    await deployNitroPreset(root);
    const config = await readNitroConfig(root);
    expect(config).toContain('compatibilityDate: "2026-01-15"');
    expect(config).not.toContain("2025-11-20");
  });

  it("still writes the default when the project configures no date", async () => {
    const root = await createProject("export default defineResuxConfig({})\n");
    await deployNitroPreset(root);
    const config = await readNitroConfig(root);
    expect(config).toContain(`compatibilityDate: "${DEFAULT_DATE}"`);
  });
});
