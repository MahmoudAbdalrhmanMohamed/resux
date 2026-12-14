import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// app.head lists noscript next to meta, link, script and style, and says those lists are accumulated. A style entry and
// a script entry both read `children`; a noscript entry dropped it, so the one head list whose whole purpose is to hold
// content rendered an empty element.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function renderHead(noscript: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-head-noscript-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "head-noscript", private: true, type: "module" }));
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ app: { head: { noscript: ${noscript} } } });\n`,
  );
  await writeFile(path.join(root, "pages", "index.vue"), "<template><main>Head</main></template>");

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return (html.match(/<noscript[^>]*>[\s\S]*?<\/noscript>/g) ?? []).join("\n");
}

describe("a noscript head entry", () => {
  it("renders its children", async () => {
    const noscript = await renderHead('[{"children": "This app needs JavaScript."}]');
    expect(noscript).toContain("This app needs JavaScript.");
  }, 180000);

  it("still renders innerHTML and a plain string", async () => {
    const html = await renderHead('[{"innerHTML": "<b>needs JS</b>"}, "plain text"]');
    expect(html).toContain("<b>needs JS</b>");
    expect(html).toContain("plain text");
  }, 180000);

  it("still renders a link inside the entry", async () => {
    const html = await renderHead('[{"link": [{"rel": "stylesheet", "href": "/nojs.css"}]}]');
    expect(html).toContain('href="/nojs.css"');
  }, 180000);
});
