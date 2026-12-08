import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
// The deploy CLI is gated by the Halal report, which a bare temp app does not have, so this exercises the
// generator the `--force` path calls.
// @ts-expect-error dist has no type declaration for a direct path import
const { generateDeploymentFiles } = await import("../dist/cli.js");

async function projectWithNitroConfig(nitroConfig: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-nitro-merge-"));
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main><p>home</p></main></template>\n");
  await writeFile(path.join(root, "resux.config.ts"), "export default defineResuxConfig({})\n");
  await writeFile(path.join(root, "nitro.config.ts"), nitroConfig);
  return root;
}

describe("deploy --force keeps what the project maintains in nitro.config.ts", () => {
  it("keeps a hand-maintained prerender.routes list and a compatibilityDate", async () => {
    const root = await projectWithNitroConfig(`import { defineNitroConfig } from "nitropack/config";

export default defineNitroConfig({
  compatibilityDate: "2025-11-11",
  prerender: {
    crawlLinks: false,
    routes: ["/hand-maintained", "/docs/intro"]
  }
});
`);
    await generateDeploymentFiles(root, "nitro", true);
    const written = await readFile(path.join(root, "nitro.config.ts"), "utf8");
    expect(written).toContain('compatibilityDate: "2025-11-11"');
    expect(written).toContain("/hand-maintained");
    expect(written).toContain("/docs/intro");
    expect(written).toContain("scanDirs");
    expect(written).toContain(".resux-nitro");
  }, 120000);

  async function warningsFor(nitroConfig: string): Promise<string[]> {
    const root = await projectWithNitroConfig(nitroConfig);
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
    try {
      await generateDeploymentFiles(root, "nitro", true);
    } finally {
      console.warn = original;
    }
    return warnings;
  }

  it("warns about a quoted top-level key Resux does not generate", async () => {
    const warnings = await warningsFor(`export default defineNitroConfig({
  "devProxy": { "/api": "http://example.test" },
  prerender: { crawlLinks: false, routes: ["/keep"] }
});
`);
    expect(warnings.join("\n")).toContain("devProxy");
  }, 120000);

  it("says so when prerender.routes holds something other than plain strings", async () => {
    const warnings = await warningsFor(`const BASE = ["/a", "/b"];
export default defineNitroConfig({
  prerender: { crawlLinks: false, routes: [...BASE, "/c"] }
});
`);
    expect(warnings.join("\n")).toContain("prerender.routes");
    expect(warnings.join("\n")).toContain("only the string routes are carried");
  }, 120000);

  it("does not warn about a comment that mentions a key", async () => {
    const warnings = await warningsFor(`export default defineNitroConfig({
  // note: this is a comment with key: value
  prerender: { crawlLinks: false, routes: ["/keep"] }
});
`);
    expect(warnings.join("\n")).not.toContain("does not generate");
  }, 120000);
});
