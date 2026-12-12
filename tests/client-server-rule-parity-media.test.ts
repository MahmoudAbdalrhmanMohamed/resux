import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";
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

  it("renders the same video for the same ResuxVideo props", async () => {
    const server = await serverMediaMarkup("ResuxVideo", videoAttrs, /<video[^>]*>/);
    const client = await clientMediaMarkup("ResuxVideo", videoAttrs, "video");
    expect(server).not.toBe("");
    expect(withoutPostMountAttrs(client)).toBe(withoutPostMountAttrs(server));
  }, 20000);
});
