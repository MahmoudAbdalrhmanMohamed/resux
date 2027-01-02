import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it, vi } from "vitest";
import { defineComponent, renderApp, type TemplateNode } from "resuxjs/runtime";
import { writeClientRuntimeModule, nextRuntimeImportQuery } from "./helpers/runtime-fixtures.js";

// The media path is the one place where the client builds a real element rather than returning a string, so this
// probe mounts it: the same ResuxImg the server renders is rendered by the client through a block patch, and the two
// elements are compared attribute by attribute. Comparing the server's markup to the client's string builder would
// skip the mounting path, which is the part that can disagree.

const videoAttrs = [
  { kind: "static", name: "src", value: "/clip.mp4" },
  { kind: "static", name: "width", value: "640" },
  { kind: "static", name: "height", value: "360" },
  { kind: "static", name: "controls", value: "true" },
] as never[];

const imgAttrs = [
  { kind: "static", name: "src", value: "/hero.png" },
  { kind: "static", name: "alt", value: "Hero" },
  { kind: "static", name: "width", value: "560" },
  { kind: "static", name: "height", value: "280" },
  { kind: "static", name: "sizes", value: "100vw" },
  { kind: "static", name: "format", value: "webp" },
] as never[];

async function serverMediaMarkup(tag: string, attrs: unknown[], selector: RegExp): Promise<string> {
  const page = defineComponent({
    id: "p1",
    name: "ParityPage",
    file: "ParityPage.vue",
    handlers: [],
    script: async () => ({}),
    template: [{ type: "element", tag, attrs, events: [], children: [] }] as TemplateNode[],
  });
  const result = await renderApp({ page, components: {}, modules: { p1: "/p1.mjs" }, route: { path: "/", params: {}, query: {}, fullPath: "/" } as never });
  return (result.html.match(selector) ?? [""])[0]!;
}

async function clientMediaMarkup(tag: string, attrs: unknown[], selector: string): Promise<string> {
  const tempDir = path.join(os.tmpdir(), `resux-media-parity-${nextRuntimeImportQuery()}`);
  await mkdir(tempDir, { recursive: true });
  const runtimeFile = path.join(tempDir, "runtime-client.mjs");
  const handlerFile = path.join(tempDir, "handler.mjs");
  await writeClientRuntimeModule(runtimeFile);
  await writeFile(
    handlerFile,
    `import { createClientComponent } from ${JSON.stringify(pathToFileURL(runtimeFile).href)};
const __template = [
  { type: "element", tag: "button", attrs: [], events: [{ name: "click", handler: "toggle" }], children: [{ type: "text", value: "Toggle" }] },
  { type: "element", tag: "section", attrs: [], events: [], if: { expression: "show.value", blockId: "b0" }, children: [
    { type: "element", tag: ${JSON.stringify(tag)}, attrs: ${JSON.stringify(attrs)}, events: [], children: [] } ] }
];
async function script(ctx) {
  const show = ctx.useState("show", () => false);
  function toggle() { show.value = !show.value; }
  return { show, toggle };
}
export default createClientComponent({ id: "m0", name: "Img", file: "Img.vue", script, template: __template, handlers: ["toggle"] });
`,
    "utf8",
  );
  const window = new Window({ url: "http://localhost/" });
  window.document.body.innerHTML = `<button data-rx-on-click="s0:m0:toggle">Toggle</button><span data-rx-block="s0:b0"></span>`;
  Object.assign(globalThis, {
    document: window.document,
    window,
    location: window.location,
    history: window.history,
    __RESUX__: {
      route: { path: "/", params: {}, query: {} },
      scopes: { s0: { id: "s0", moduleId: "m0", state: {}, asyncData: {} } },
      modules: { m0: pathToFileURL(handlerFile).href },
    },
    __RESUX_INSTALLED__: false,
  });
  await import(`${pathToFileURL(runtimeFile).href}?test=${nextRuntimeImportQuery()}`);
  window.document.querySelector("button")!.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !window.document.querySelector(selector)) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  // The opening tag only, so the comparison is like for like: the server side is read with a /<tag ...>/ match.
  const element = window.document.querySelector(selector);
  const outer = element?.outerHTML ?? "";
  return outer.slice(0, outer.indexOf(">") + 1);
}

// The client's managed video controls initialise from requestIdleCallback with a 1200ms timeout (part-media.ts), so
// whether these attributes are set by the time the element appears depends on how busy the runner is: a loaded macOS
// runner read the post-init shape while every other job read the pre-init one. They describe the control shell after
// mount, not the element the component builds, so they are stripped from both sides before the comparison.
const POST_MOUNT_MEDIA_ATTRS = /\sdata-rx-video-(?:speed-initialized|active-speed|default-speed-applied)="[^"]*"/g;

const withoutPostMountAttrs = (markup: string): string => markup.replace(POST_MOUNT_MEDIA_ATTRS, "");

describe("client and server agree on the media element they build", () => {
  it("renders the same img for the same ResuxImg props", async () => {
    const server = await serverMediaMarkup("ResuxImg", imgAttrs, /<img[^>]*>/);
    const client = await clientMediaMarkup("ResuxImg", imgAttrs, "img");
    expect(server).not.toBe("");
    expect(withoutPostMountAttrs(client)).toBe(withoutPostMountAttrs(server));
  }, 20000);

  it("gives the same load-strategy decision on both renderers, and consumes the prop", async () => {
    // `load-strategy` was read by the server renderer and ignored by the client one, so a page that stated the documented
    // prop got the withheld source in the first paint and an eager video as soon as the client rendered it - the LCP
    // competition the strategy exists to prevent. The rows below are the same node through both renderers.
    const rows = [
      { strategy: "lazy", withholds: true },
      { strategy: "visible", withholds: true },
      { strategy: "VISIBLE", withholds: true },
      { strategy: "page-ready", withholds: true },
      { strategy: "bogus", withholds: false },
    ];
    for (const row of rows) {
      const attrs = [
        { kind: "static", name: "src", value: "/clip.mp4" },
        { kind: "static", name: "load-strategy", value: row.strategy },
      ];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const server = await serverMediaMarkup("ResuxVideo", attrs, /<video[^>]*>/);
      const client = await clientMediaMarkup("ResuxVideo", attrs, "video");
      const warnings = warn.mock.calls.map((call) => String(call[0]));
      warn.mockRestore();

      // The decision, and the element: both renderers produce the same markup for the same props.
      expect(withoutPostMountAttrs(client), row.strategy).toBe(withoutPostMountAttrs(server));
      // The prop is consumed, not emitted as an attribute of the element.
      expect(server).not.toContain("load-strategy");
      expect(client).not.toContain("load-strategy");
      if (row.withholds) {
        expect(server, row.strategy).toContain("data-rx-lazy-src");
        expect(server, row.strategy).not.toContain(' src="/clip.mp4"');
      } else {
        // An unknown value warns on both sides with the server's own string, and falls back to the props alone.
        expect(server).toContain('src="/clip.mp4"');
        expect(warnings.some((line) => line.includes('unknown load-strategy "bogus"')), "the client warns too").toBe(true);
      }
    }
  }, 60000);

  it("normalises a load-strategy the same way on both renderers", async () => {
    // The client copy has to normalise like the server's: trim, then lower-case. A value written with either would
    // otherwise be lazy on the server and unknown on the client, and nothing would say so - the divergence would only
    // show as a video that withholds its source until the first client render and then goes eager.
    for (const strategy of [" Lazy ", " Page-Ready ", "\tVISIBLE\n"]) {
      const attrs = [
        { kind: "static", name: "src", value: "/clip.mp4" },
        { kind: "static", name: "load-strategy", value: strategy },
      ];
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const server = await serverMediaMarkup("ResuxVideo", attrs, /<video[^>]*>/);
      const client = await clientMediaMarkup("ResuxVideo", attrs, "video");
      const warned = warn.mock.calls.map((call) => String(call[0]));
      warn.mockRestore();

      expect(withoutPostMountAttrs(client), strategy).toBe(withoutPostMountAttrs(server));
      expect(server, strategy).toContain("data-rx-lazy-src");
      // A known strategy after normalisation, so neither side reports it as unknown.
      expect(warned.some((line) => line.includes("unknown load-strategy")), strategy).toBe(false);
    }
  }, 60000);

  // The precedence the prop documents: a prop on the element is the more specific statement, so an explicit `loading`
  // wins over a disagreeing `load-strategy`. Both directions are rows here, because the rule is asymmetric - the prop
  // wins whether it asks for lazy or for eager - and a renderer that got the precedence backwards would only be caught
  // by the direction it broke. The doc comment on resolveVideoLoadStrategy (src/runtime/index.ts) states the second row:
  // `load-strategy="eager" loading="lazy"` loads lazily.
  const PRECEDENCE_ROWS = [
    { label: 'loading="lazy" beats load-strategy="eager"', loading: "lazy", strategy: "eager", withholds: true },
    { label: 'loading="eager" beats load-strategy="lazy"', loading: "eager", strategy: "lazy", withholds: false },
  ];

  it.each(PRECEDENCE_ROWS)(
    "lets an explicit loading prop win over load-strategy on both renderers: $label",
    async (row) => {
      const attrs = [
        { kind: "static", name: "src", value: "/clip.mp4" },
        { kind: "static", name: "loading", value: row.loading },
        { kind: "static", name: "load-strategy", value: row.strategy },
      ];
      const server = await serverMediaMarkup("ResuxVideo", attrs, /<video[^>]*>/);
      const client = await clientMediaMarkup("ResuxVideo", attrs, "video");
      expect(withoutPostMountAttrs(client), row.label).toBe(withoutPostMountAttrs(server));
      if (row.withholds) {
        // Lazy, because the explicit prop wins: the source is withheld and the observer has something to take.
        expect(server, row.label).toContain("data-rx-lazy-src");
        expect(server, row.label).not.toContain(' src="/clip.mp4"');
      } else {
        // Eager, because the explicit prop wins the other way: the source is in the first paint.
        expect(server, row.label).toContain(' src="/clip.mp4"');
        expect(server, row.label).not.toContain("data-rx-lazy-src");
      }
    },
    60000,
  );

  it("renders the same video for the same ResuxVideo props", async () => {
    const server = await serverMediaMarkup("ResuxVideo", videoAttrs, /<video[^>]*>/);
    const client = await clientMediaMarkup("ResuxVideo", videoAttrs, "video");
    expect(server).not.toBe("");
    expect(withoutPostMountAttrs(client)).toBe(withoutPostMountAttrs(server));
  }, 20000);
});
