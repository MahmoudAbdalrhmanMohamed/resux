import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The fonts reference documents `weights` as the weights to include, and its example names several:
//
//   families: [{ name: 'Inter', provider: 'local', src: '/fonts/Inter.woff2', weights: [400, 700] }]
//
// With one src the module built a single face at family.weight and ignored the array, so the 700 face never existed and
// a heading rendered with synthetic bold. A family with an explicit `faces` list is unchanged: that list is still used
// exactly as written.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function renderCss(family: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-fonts-weights-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await mkdir(path.join(root, "public", "fonts"), { recursive: true });
  await writeFile(path.join(root, "public", "fonts", "Inter.woff2"), "not-a-real-font");
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "fonts-weights", private: true, type: "module" }));
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ modules: [["resuxjs/fonts", { families: [${family}] }]] });\n`,
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Fonts</main></template>");

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return html;
}

function faceWeights(html: string, family: string): string[] {
  const faces = html.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  return faces
    .filter((face) => face.includes(`"${family}"`))
    .map((face) => /font-weight:\s*([^;]+);/.exec(face)?.[1].trim() ?? "")
    .filter(Boolean)
    .sort();
}

describe("fonts weights with a single src", () => {
  it("emits one face per configured weight", async () => {
    const html = await renderCss('{ name: "Inter", provider: "local", src: "/fonts/Inter.woff2", weights: [400, 700] }');
    expect(faceWeights(html, "Inter")).toEqual(["400", "700"]);
  }, 180000);

  it("emits one face at 400 when no weights are configured", async () => {
    const html = await renderCss('{ name: "Inter", provider: "local", src: "/fonts/Inter.woff2" }');
    expect(faceWeights(html, "Inter")).toEqual(["400"]);
  }, 180000);

  it("leaves an explicit faces list exactly as written", async () => {
    const html = await renderCss(
      '{ name: "Inter", provider: "local", faces: [{ src: "/fonts/Inter.woff2", weight: 300 }, { src: "/fonts/Inter.woff2", weight: 600, style: "italic" }] }',
    );
    expect(faceWeights(html, "Inter")).toEqual(["300", "600"]);
  }, 180000);
});
