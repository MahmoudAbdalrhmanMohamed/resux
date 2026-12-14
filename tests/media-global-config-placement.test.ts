import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The media reference documents the image defaults at the top level of resux.config.ts:
//
//   export default defineResuxConfig({
//     image: { provider: 'resux', quality: 82, format: 'webp', cache: '7d' }
//   })
//
// Nothing read that key. The build warned that "image" is not a recognised Resux config key and the renderer, which
// reads runtimeConfig.public.image, saw nothing, so every image shipped untransformed while the project believed it had
// set global defaults. Both placements have to work now.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function renderFixture(config: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-image-config-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "image-config", private: true, type: "module" }));
  await writeFile(path.join(root, "pages", "index.vue"), '<template><main><ResuxImg src="/p.jpg" alt="p" widths="320" /></main></template>');
  await writeFile(path.join(root, "resux.config.ts"), config);

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  const img = /<img[^>]*>/.exec(html)?.[0] ?? "";
  expect(img, "the page renders an image").not.toBe("");
  return img;
}

describe("global image defaults", () => {
  it("applies them from the documented top-level image key", async () => {
    const img = await renderFixture(
      'export default defineResuxConfig({ image: { quality: 82, format: "webp", cache: "7d" } });\n',
    );
    expect(img).toContain("q=82");
    expect(img).toContain("f=webp");
    expect(img).toContain("cache=7d");
  }, 180000);

  it("still applies them from runtimeConfig.public.image", async () => {
    const img = await renderFixture(
      'export default defineResuxConfig({ runtimeConfig: { public: { image: { quality: 82, format: "webp", cache: "7d" } } } });\n',
    );
    expect(img).toContain("q=82");
    expect(img).toContain("f=webp");
    expect(img).toContain("cache=7d");
  }, 180000);

  it("lets the public placement win when a project sets both", async () => {
    const img = await renderFixture(
      'export default defineResuxConfig({ image: { quality: 82, format: "webp", cache: "7d" }, runtimeConfig: { public: { image: { quality: 55 } } } });\n',
    );
    expect(img).toContain("q=55");
    expect(img).toContain("f=webp");
  }, 180000);
});

describe("global image defaults, conflicting placements", () => {
  it("keeps the top-level config when public.image is not an object", async () => {
    const img = await renderFixture(
      'export default defineResuxConfig({ image: { quality: 82, format: "webp" }, runtimeConfig: { public: { image: "nonsense" } } });\n',
    );
    expect(img).toContain("q=82");
    expect(img).toContain("f=webp");
  }, 180000);


});
