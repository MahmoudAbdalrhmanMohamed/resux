import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// A colour prop on a stroke design turned the outline back into a filled pill, and only on the server: the server renderer
// read `color` as a reason to write fill="currentColor" while the client component kept fill none, so the same props drew
// two different icons. The mask helper had the same read and was covered by nothing.
//
// This page is the end-to-end proof for both, because the paint has to survive the build and reach the document: it renders
// a coloured stroke icon, a coloured filled icon, a coloured stroke icon in css mode, and a statically inlined stroke icon
// whose class identifies it. Every assertion is on what the page says about the glyph, not on a flag or a class.
//
// The css-mode assertion also pins the url quoting: the encoded svg's attributes are single-quoted, so `url('...')` ends at
// the first of them, the declaration is dropped and the span paints as a solid square of background-color with no mask at
// all - which is what the server renderer did for every icon in 1.14.0.

const roots: string[] = [];
let html = "";

beforeAll(async () => {
  html = await renderPage();
}, 240000);

afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function renderPage(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-icons-colour-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icons-colour", private: true, type: "module" }));
  await writeFile(path.join(root, "resux.config.ts"), `export default defineResuxConfig({ modules: [["resuxjs/icons", {}]] });\n`);
  await writeFile(
    path.join(root, "pages", "index.vue"),
    `<template><main>
      <Icon name="gg:mouse" color="#e11" />
      <Icon name="mdi:facebook" color="#e11" />
      <Icon name="gg:mouse" mode="css" color="#e11" />
      <Icon name="gg:mouse" class="plain-mouse" />
    </main></template>`
  );

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return html;
}

function unescapeAttributeValue(value: string): string {
  return value
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function spansFor(html: string, name: string): string[] {
  return [...html.matchAll(new RegExp(`<span[^>]*data-icon-name="${name}"[^>]*>[\\s\\S]*?</span>`, "g"))].map((m) => m[0]);
}

function svgTagOf(span: string): string {
  const tag = /<svg[^>]*>/.exec(span)?.[0];
  expect(tag, "the icon rendered an svg").toBeTruthy();
  return tag!;
}

function styleOf(span: string): string {
  const value = /style="([^"]*)"/.exec(span)?.[1] ?? "";
  return unescapeAttributeValue(value);
}

describe("a colour prop on an outline icon", () => {
  it("keeps the outline on the server renderer, and still applies the colour", async () => {
    const span = spansFor(html, "gg:mouse").find((candidate) => !candidate.includes("resux-icon--css"));
    expect(span, "the svg-mode mouse rendered").toBeTruthy();

    const svg = svgTagOf(span!);
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-width="2"');
    expect(styleOf(span!), "the colour still reaches the glyph through currentColor").toContain("color: #e11");
  });

  it("leaves a filled icon filled when it is given a colour", async () => {
    const span = spansFor(html, "mdi:facebook")[0];
    expect(span, "the facebook icon rendered").toBeTruthy();
    const svg = svgTagOf(span);
    expect(svg).toContain('fill="currentColor"');
    expect(svg).not.toContain("stroke");
  });

  it("keeps the outline through the css mask, and quotes the url so the mask is not dropped", async () => {
    const span = spansFor(html, "gg:mouse").find((candidate) => candidate.includes("resux-icon--css"));
    expect(span, "the css-mode mouse rendered").toBeTruthy();

    const style = styleOf(span!);
    const url = /mask: url\("data:image\/svg\+xml;utf8,([^"]*)"\)/.exec(style);
    expect(url, "the mask url is double-quoted, so the encoded svg's own quotes cannot end it").not.toBeNull();

    // The encoder leaves attribute quotes as single quotes and leaves spaces raw, so decode and normalise them.
    const svg = decodeURIComponent(url![1]).replaceAll("'", '"');
    expect(svg).toContain('fill="none"');
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).toContain('stroke-width="2"');
  });

  it("draws the same outline when no colour is asked for", async () => {
    // Which element the build hands this tag to is the module wiring's business, not this fix's: the static transform
    // inlines a plain icon and leaves a coloured one to the component. So the assertion follows the class the caller
    // passed rather than assuming a span or a bare svg, and holds either way.
    const at = html.indexOf("plain-mouse");
    expect(at, "the icon with a class rendered").toBeGreaterThan(-1);
    const around = html.slice(Math.max(0, at - 400), at + 400);
    const svg = /<svg[^>]*>/.exec(around)?.[0];
    expect(svg, "the icon rendered an svg").toBeTruthy();
    expect(svg!).toContain('fill="none"');
    expect(svg!).toContain('stroke="currentColor"');
    expect(svg!).toContain('stroke-width="2"');
  });
});
