import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildProject } from "resuxjs/compiler";
import { createResuxNodeHandler } from "resuxjs/node";

// The icons reference documents `defaultSize` as the size an icon renders at when the tag carries no size. The template
// renderer never read it, so <Icon /> rendered at the svg's hardcoded 1em whatever the module said, while an explicit
// size="2em" worked.
//
// The renderer now answers with the module's own default (1.25rem) when the project set no `defaultSize`, which is the
// same default the Vue component's size prop carries: one number on both paths, so an icon does not resize when the
// component takes over. A project that sets `defaultSize` still overrides it, and an explicit `size` wins over both.

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots.splice(0, roots.length)) {
    await rm(root, { recursive: true, force: true });
  }
});

async function renderIcons(moduleOptions: string, tags: string): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "resux-icons-size-"));
  roots.push(root);
  await mkdir(path.join(root, "pages"), { recursive: true });
  await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "icons-size", private: true, type: "module" }));
  await writeFile(
    path.join(root, "resux.config.ts"),
    `export default defineResuxConfig({ modules: [["resuxjs/icons", ${moduleOptions}]] });\n`,
  );
  await writeFile(path.join(root, "pages", "index.vue"), `<template><main>${tags}</main></template>`);

  await buildProject(root);

  const handler = createResuxNodeHandler({ appRoot: root });
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return html;
}

function iconSpans(html: string): string[] {
  return html.match(/<span[^>]*data-icon-name[^>]*>/g) ?? [];
}

function styleOf(span: string): string {
  return /style="([^"]*)"/.exec(span)?.[1] ?? "";
}

const ONE_ICON = '<Icon name="lucide:check" />';

describe("the icons module's defaultSize", () => {
  it("renders the module's default size when the project did not set one", async () => {
    const html = await renderIcons("{}", ONE_ICON);
    const [span] = iconSpans(html);
    expect(span, "the icon rendered").toBeTruthy();
    expect(styleOf(span)).toContain("font-size: 1.25rem");
    expect(styleOf(span)).toContain("width: 1.25rem");
    expect(styleOf(span)).toContain("height: 1.25rem");
  }, 180000);

  it("renders the configured size when the project set one", async () => {
    const html = await renderIcons('{ defaultSize: "3em" }', ONE_ICON);
    const [span] = iconSpans(html);
    expect(styleOf(span)).toContain("font-size: 3em");
    expect(styleOf(span)).toContain("width: 3em");
    expect(styleOf(span)).toContain("height: 3em");
  }, 180000);

  it("leaves an explicit size prop in charge, including size 0", async () => {
    const html = await renderIcons(
      '{ defaultSize: "3em" }',
      '<Icon name="lucide:check" size="2em" /><Icon name="lucide:check" size="0" />',
    );
    const spans = iconSpans(html);
    expect(styleOf(spans[0])).toContain("font-size: 2em");
    expect(styleOf(spans[1])).toContain("font-size: 0px");
  }, 180000);
});
