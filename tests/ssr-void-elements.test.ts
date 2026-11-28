import { mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { compileVueSource } from "resuxjs/compiler";
import { defineComponent, renderApp, renderAppAsync, type ComponentDefinition } from "resuxjs/runtime";

const tempDirs: string[] = [];
afterAll(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

async function renderSfc(template: string): Promise<string> {
  const component = compileVueSource(`<template>${template}</template>`, { file: "/tmp/Void.vue", id: "void", name: "Void" });
  const dir = await mkdtemp(path.join(process.cwd(), "tests", ".void-"));
  tempDirs.push(dir);
  const file = path.join(dir, "Void.mjs");
  await writeFile(file, component.serverSource);
  const page = (await import(pathToFileURL(file).href)).default;
  const result = await renderAppAsync({
    page, components: {}, modules: { void: "/void.mjs" },
    route: { path: "/", params: {}, query: {}, fullPath: "/" } as never,
  });
  return typeof result === "string" ? result : (result as { html: string }).html;
}

const VOID = ["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"];

async function render(tags: string[]): Promise<string> {
  const page: ComponentDefinition = defineComponent({
    id: "m-void",
    name: "VoidPage",
    file: "VoidPage.vue",
    handlers: [],
    async script() { return {}; },
    template: [{
      type: "element",
      tag: "main",
      attrs: [],
      events: [],
      children: tags.map((tag) => ({
        type: "element" as const,
        tag,
        attrs: tag === "img" ? [{ kind: "static" as const, name: "src", value: "/a.png" }, { kind: "static" as const, name: "alt", value: "x" }] : [],
        events: [],
        children: [],
      })),
    }],
  });
  const result = await renderApp({ page, route: { path: "/", params: {}, query: {} } });
  return result.html;
}

describe("SSR void elements", () => {
  it.each(VOID)("does not emit a closing tag for <%s>", async (tag) => {
    const html = await render([tag]);
    expect(html).toContain(`<${tag}`);
    expect(html).not.toContain(`</${tag}>`);
  });

  it("keeps attributes and does not double line breaks", async () => {
    const html = await render(["img", "br", "input", "hr"]);
    expect(html).toContain('src="/a.png"');
    expect(html).not.toMatch(/<\/(img|br|input|hr)>/);
    expect((html.match(/<br/g) ?? []).length).toBe(1);
  });

  it("still closes normal elements", async () => {
    const html = await render(["div", "span", "p"]);
    expect(html).toContain("</div>");
    expect(html).toContain("</span>");
    expect(html).toContain("</p>");
    expect(html).toContain("</main>");
  });

  it.each([
    ['<img src="/a.png" alt="x"><br><input type="text"><hr>', "html void forms"],
    ['<img src="/a.png" alt="x" /><br /><input type="text" /><hr />', "self-closing forms"],
  ])("compiled SFC (%s) renders void elements without closing tags", async (markup) => {
    const html = await renderSfc(`<main>${markup}<p>a</p></main>`);
    expect(html).toMatch(/<img[^>]*src="\/a\.png"[^>]*>/);
    expect(html).not.toMatch(/<\/(img|br|input|hr)>/);
    expect((html.match(/<br/g) ?? []).length).toBe(1);
    expect(html).toContain("</p>");
  });
});
