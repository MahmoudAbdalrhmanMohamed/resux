import { describe, expect, it, vi } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function write(root: string, file: string, source: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), source, "utf8");
}

async function buildFixture(name: string, config: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-module-config-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", "<template><main>ok</main></template>");
  await write(root, "resux.config.ts", config);
  await buildProject(root, path.join(root, ".resux"));
  return path.join(root, ".resux", "public");
}

async function buildFixtureRoot(name: string, config: string): Promise<string> {
  const root = path.join(os.tmpdir(), `resux-module-config-${name}-${Date.now()}`);
  await write(root, "package.json", JSON.stringify({ name, private: true, type: "module" }));
  await write(root, "pages/index.vue", "<template><main>ok</main></template>");
  await write(root, "resux.config.ts", config);
  await buildProject(root, path.join(root, ".resux"));
  return root;
}

const exists = async (file: string): Promise<boolean> => {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
};

describe("module options from a top-level config key", () => {
  it("gives seo, aeo and geo the options a project writes under their own key", async () => {
    const publicDir = await buildFixture(
      "object-form",
      `export default defineResuxConfig({
  modules: ['resuxjs/seo', 'resuxjs/aeo', 'resuxjs/geo'],
  seo: { siteUrl: 'https://example.com' },
  aeo: { siteUrl: 'https://example.com', name: 'Acme', description: 'What Acme does.' },
  geo: { aiCrawlers: 'search-only' }
})
`,
    );

    expect(await exists(path.join(publicDir, "sitemap.xml"))).toBe(true);
    expect(await exists(path.join(publicDir, "robots.txt"))).toBe(true);
    expect(await exists(path.join(publicDir, "llms.txt"))).toBe(true);

    const sitemap = await readFile(path.join(publicDir, "sitemap.xml"), "utf8");
    expect(sitemap).toContain("<loc>https://example.com/</loc>");

    const robots = await readFile(path.join(publicDir, "robots.txt"), "utf8");
    expect(robots).toContain("User-agent: OAI-SearchBot\nAllow: /");
    expect(robots).toContain("User-agent: GPTBot\nDisallow: /");
    expect(robots.trimEnd().endsWith("Sitemap: https://example.com/sitemap.xml")).toBe(true);

    const llms = await readFile(path.join(publicDir, "llms.txt"), "utf8");
    expect(llms).toContain("# Acme");
  }, 120000);

  it("does not report a module's own config key as unknown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await buildFixture(
        "no-warning",
        `export default defineResuxConfig({
  modules: ['resuxjs/seo', 'resuxjs/aeo', 'resuxjs/geo'],
  seo: { siteUrl: 'https://example.com' },
  aeo: { siteUrl: 'https://example.com' },
  geo: { aiCrawlers: 'closed' }
})
`,
      );
      const messages = warn.mock.calls.map((call) => String(call[0]));
      for (const key of ["seo", "aeo", "geo"]) {
        expect(messages.some((message) => message.includes(`"${key}" is not a recognised Resux config key`)), key).toBe(false);
      }
    } finally {
      warn.mockRestore();
    }
  }, 120000);

  it("merges the key with a tuple, and the tuple wins on a collision", async () => {
    const publicDir = await buildFixture(
      "tuple-wins",
      `export default defineResuxConfig({
  modules: [
    ['resuxjs/seo', { siteUrl: 'https://tuple.example' }]
  ],
  seo: { siteUrl: 'https://key.example', robots: false }
})
`,
    );

    const sitemap = await readFile(path.join(publicDir, "sitemap.xml"), "utf8");
    expect(sitemap).toContain("<loc>https://tuple.example/</loc>");
    expect(sitemap).not.toContain("key.example");
    // `robots: false` comes from the key and survives the merge, so the tuple only overrides what it names.
    expect(await exists(path.join(publicDir, "robots.txt"))).toBe(false);
  }, 120000);

  it("gives the i18n module the options a project writes under `i18n`", async () => {
    const root = await buildFixtureRoot(
      "i18n-key",
      `export default defineResuxConfig({
  modules: ['resuxjs/i18n'],
  i18n: {
    defaultLocale: 'ar',
    strategy: 'prefix',
    locales: [{ code: 'ar', name: 'Arabic' }, { code: 'en', name: 'English' }]
  }
})
`,
    );

    // The module writes the locale it was given into the app's runtime config, so the key reaching it is visible here.
    const config = await readFile(path.join(root, ".resux", "server", "config.mjs"), "utf8");
    expect(config).toContain('"defaultLocale": "ar"');
    expect(config).toContain('"strategy": "prefix"');
  }, 120000);
});
