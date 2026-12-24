import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";

// `siteUrl` is the app's own origin, and the server reads it so a media fallback is resolved from configuration rather
// than from a request header. Two rules from the project's own discipline apply: a value that can never work fails the
// build instead of being ignored, and a value that is merely lossy warns and is reduced rather than silently dropped.

async function buildWith(config: string | null): Promise<{ outDir: string; manifest: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-site-origin-"));
  const outDir = path.join(root, ".resux");
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "site-origin", type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>ok</main></template>");
  if (config !== null) {
    await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({ siteUrl: ${config} });\n`);
  }
  await buildProject(root, outDir);
  return { outDir, manifest: await readFile(path.join(outDir, "server", "manifest.mjs"), "utf8") };
}

function siteOriginOf(manifest: string): string | null {
  const match = manifest.match(/^export const siteOrigin = (.+);$/m);
  expect(match, "the manifest carries siteOrigin").not.toBeNull();
  return JSON.parse(match![1]);
}

describe("siteUrl", () => {
  it("is written to the manifest as its origin", async () => {
    const { manifest } = await buildWith('"https://example.com/"');
    expect(siteOriginOf(manifest)).toBe("https://example.com");
  });

  it("keeps a port and drops nothing else", async () => {
    const { manifest } = await buildWith('"http://127.0.0.1:4321"');
    expect(siteOriginOf(manifest)).toBe("http://127.0.0.1:4321");
  });

  it("is null when the app states no origin", async () => {
    const { manifest } = await buildWith(null);
    expect(siteOriginOf(manifest)).toBeNull();
  });

  it.each([
    ['"example.com"', /not an absolute URL/],
    ['"ftp://example.com"', /must use http or https/],
    ['"https://example.com/?a=1"', /carries a query/],
    ["42", /must be a string/],
    ['""', /is set but empty/],
    ['"https://user:pass@example.com"', /cannot include credentials/],
  ])("fails the build for %s", async (value, message) => {
    await expect(buildWith(value)).rejects.toThrow(message);
  });

  it("reduces a path to the origin and warns", async () => {
    const warnings: string[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => { warnings.push(args.join(" ")); };
    try {
      const { manifest } = await buildWith('"https://example.com/app"');
      expect(siteOriginOf(manifest)).toBe("https://example.com");
    } finally {
      console.warn = original;
    }
    expect(warnings.join("\n")).toContain('"siteUrl" includes the path');
  });
});
