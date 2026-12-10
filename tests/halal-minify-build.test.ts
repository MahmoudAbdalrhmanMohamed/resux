import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// A project can set `minify: true` in its own nitro.config.ts. Nitro then drops the raw config chunk from the
// deployment, so the site would ship without the policy its runtime reads and refuse every request. The build has to
// stop and name the deployment copy it could not find. This runs the real build, not a hand-made directory layout.
const cliEntry = path.resolve(__dirname, "../dist/bin.js");

async function minifiedProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-minify-build-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "minify-probe", version: "0.0.0", type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><p>home</p></main></template>\n");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({});\n");
  await writeFile(
    path.join(root, "resux.halal.config.ts"),
    'export default { projectType: "portfolio", halalAI: { categories: { gambling: "block" } } };\n',
  );
  await writeFile(path.join(root, "nitro.config.ts"), "export default { minify: true };\n");
  return root;
}

describe("a build that would deploy without the halal policy", () => {
  it("refuses a minify: true build whose deployment copy has no config chunk", async () => {
    const root = await minifiedProject();
    try {
      const run = spawnSync(process.execPath, [cliEntry, "build"], {
        cwd: root,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, NO_COLOR: "1" },
      });
      const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;

      // Nitro really did minify: the deployment carries the minified raw chunk and no config chunk at all.
      const rawChunks = path.join(root, ".output", "server", "chunks", "raw");
      expect(existsSync(path.join(rawChunks, "main.mjs"))).toBe(true);
      expect(existsSync(path.join(rawChunks, "config.mjs"))).toBe(false);

      expect(run.status).toBe(1);
      expect(output).toContain("Built-output guard failed");
      expect(output).toContain(path.join(rawChunks, "config.mjs"));
      expect(output).toContain(path.join(root, "resux.halal.config.ts"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});
